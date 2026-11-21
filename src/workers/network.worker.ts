/**
 * Network Worker (Fase 6 — Konsumen Queue "network")
 * ---------------------------------------------------------------------------
 * Menegakkan aturan .clinerules §3 & docs/queueing-architecture.md:
 *  - Tidak ada mutasi RouterOS di jalur request; hanya worker ini yang berinteraksi.
 *  - Serial per router via `withRouterLock`.
 *  - Rate limit per router via `RouterRateLimiter.waitForRouterSlot`.
 *  - 1 job = 1 sesi API: login sekali, baca state dulu (`/ppp/secret/print`),
 *    baru tulis (`/ppp/secret/set` atau `/ppp/secret/remove`), kick sesi aktif bila perlu, logout di `finally`.
 *  - Idempoten: catat di `network_action_jobs` dengan `idempotency_key`.
 */
import type { Logger } from '../core/logger.js';
import type { Connectable, ReleasableClient } from '../core/database/transaction.js';
import { withTransaction } from '../core/database/transaction.js';
import type { MikroTikTransport } from '../integrations/mikrotik/FakeMikroTikTransport.js';
import { NetworkActionDao } from '../modules/network/dao/NetworkActionDao.js';
import type { QueuedJobRecord } from '../queues/contracts.js';
import { RouterRateLimiter } from '../queues/ratelimit.js';

export interface NetworkWorkerDeps {
  readonly pool: Connectable<ReleasableClient>;
  readonly transport: MikroTikTransport;
  readonly limiter: RouterRateLimiter;
  readonly logger: Logger;
  readonly clock?: { now(): Date } | undefined;
  /** Global Kill Switch (default false). Bila true, semua mutasi ditahan. */
  readonly globalKillSwitch?: boolean | undefined;
}

export type NetworkJobResultStatus = 'succeeded' | 'skipped' | 'failed' | 'dead_letter';

export type SupportedWorkerAction =
  | 'isolate'
  | 'unisolate'
  | 'provision'
  | 'mac_bind'
  | 'deprovision';

export interface NetworkJobResult {
  readonly status: NetworkJobResultStatus;
  readonly customerId?: bigint | undefined;
  readonly routerKode: string | null;
  readonly targetProfile?: string | null | undefined;
  readonly previousProfile?: string | null | undefined;
  readonly reason?: string | undefined;
}

export class NetworkWorker {
  private readonly clock: { now(): Date };
  private killSwitchActive: boolean;

  constructor(private readonly deps: NetworkWorkerDeps) {
    this.clock = deps.clock ?? { now: () => new Date() };
    this.killSwitchActive = Boolean(deps.globalKillSwitch);
  }

  setKillSwitch(active: boolean): void {
    this.killSwitchActive = active;
  }

  isKillSwitchActive(): boolean {
    return this.killSwitchActive;
  }

  async processJob(job: QueuedJobRecord): Promise<NetworkJobResult> {
    const now = this.clock.now();
    const rawData = job.data as {
      customerId?: string | number;
      routerId?: string | number;
      aggregateId?: string | number;
      trigger?: string;
      macAddress?: string;
      pppoeUsername?: string;
      payload?: Record<string, unknown>;
      [key: string]: unknown;
    };

    const innerPayload =
      rawData.payload && typeof rawData.payload === 'object' ? rawData.payload : rawData;

    // 1. Jika event adalah capability probe read-only ('network.health_check.requested')
    if (job.eventName.includes('health_check') || job.eventName.includes('probe')) {
      const rIdRaw = innerPayload['routerId'] ?? rawData.routerId ?? rawData.aggregateId;
      if (!rIdRaw || !/^\d+$/.test(String(rIdRaw))) {
        throw new Error(`Job probe ${job.jobId} tidak memuat routerId numerik`);
      }
      return this.probeRouterHealth(BigInt(String(rIdRaw)), now);
    }

    const customerIdRaw =
      innerPayload['customerId'] ?? rawData.customerId ?? rawData.aggregateId;
    if (!customerIdRaw || !/^\d+$/.test(String(customerIdRaw))) {
      throw new Error(`Job ${job.jobId} tidak memuat customerId numerik yang valid`);
    }
    const customerId = BigInt(String(customerIdRaw));

    const actionType = this.resolveActionType(job.eventName);
    const macAddress =
      typeof innerPayload['macAddress'] === 'string'
        ? innerPayload['macAddress']
        : typeof rawData.macAddress === 'string'
          ? rawData.macAddress
          : null;

    let target: import('../modules/network/dao/NetworkActionDao.js').CustomerNetworkTargetRow | null =
      null;
    await withTransaction(this.deps.pool, async (client) => {
      const dao = new NetworkActionDao(client);
      target = await dao.getCustomerNetworkTarget(customerId);
    });

    if (!target) {
      this.deps.logger.warn({
        msg: 'network_job_customer_not_found',
        customer_id: customerId.toString(),
      });
      return {
        status: 'skipped',
        customerId,
        routerKode: null,
        targetProfile: null,
        previousProfile: null,
        reason: 'customer_not_found',
      };
    }

    const currentTarget =
      target as import('../modules/network/dao/NetworkActionDao.js').CustomerNetworkTargetRow;
    const routerKode = currentTarget.router_kode;
    const payloadUsername =
      typeof innerPayload['pppoeUsername'] === 'string'
        ? innerPayload['pppoeUsername']
        : typeof rawData.pppoeUsername === 'string'
          ? rawData.pppoeUsername
          : null;
    const username = currentTarget.pppoe_username ?? payloadUsername;

    const targetProfile =
      actionType === 'deprovision'
        ? null
        : actionType === 'isolate'
          ? 'ISOLIR'
          : currentTarget.mikrotik_profile_name ?? 'DEFAULT-PLAN';

    const idempotencyKey =
      job.jobId || `${actionType}:${customerId}:${now.toISOString().slice(0, 10)}`;

    // 2. Kill Switch check (global atau router dinonaktifkan)
    if (this.killSwitchActive || !currentTarget.router_is_active) {
      await withTransaction(this.deps.pool, async (client) => {
        const dao = new NetworkActionDao(client);
        const { job: actionJob } = await dao.ensureAndStartJob({
          jobRef: `NAJ-${job.jobId.slice(0, 40)}`,
          actionType,
          customerId,
          networkRouterId: currentTarget.router_id,
          targetProfile,
          idempotencyKey,
          bullJobId: job.jobId,
          source: String(innerPayload['trigger'] ?? rawData.trigger ?? 'system'),
          payload: rawData,
          now,
        });
        await dao.markSkipped(actionJob.id, 'kill_switch_active', null, now);
      });
      return {
        status: 'skipped',
        customerId,
        routerKode,
        targetProfile,
        previousProfile: null,
        reason: 'kill_switch_active',
      };
    }

    if (!routerKode || !username) {
      await withTransaction(this.deps.pool, async (client) => {
        const dao = new NetworkActionDao(client);
        const { job: actionJob } = await dao.ensureAndStartJob({
          jobRef: `NAJ-${job.jobId.slice(0, 40)}`,
          actionType,
          customerId,
          networkRouterId: currentTarget.router_id,
          targetProfile,
          idempotencyKey,
          bullJobId: job.jobId,
          source: String(innerPayload['trigger'] ?? rawData.trigger ?? 'payment_webhook'),
          payload: rawData,
          now,
        });
        await dao.markSkipped(actionJob.id, 'missing_router_or_username', null, now);
      });

      return {
        status: 'skipped',
        customerId,
        routerKode,
        targetProfile,
        previousProfile: null,
        reason: 'missing_router_or_username',
      };
    }

    return this.executeRouterJob({
      currentTarget,
      routerKode,
      username,
      actionType,
      targetProfile,
      macAddress,
      idempotencyKey,
      job,
      data: rawData,
      now,
    });
  }

  private sanitizeErrorMessage(raw: string): string {
    return raw
      .replace(/=password=[^ ]*/gi, '=password=***')
      .replace(/password\s*=\s*[^ ,;]+/gi, 'password=***')
      .slice(0, 380);
  }

  private resolveActionType(eventName: string): SupportedWorkerAction {
    if (eventName.includes('deprovision')) return 'deprovision';
    if (eventName.includes('provision')) return 'provision';
    if (eventName.includes('mac_bind')) return 'mac_bind';
    if (eventName.includes('isolate') && !eventName.includes('unisolate')) return 'isolate';
    return 'unisolate';
  }

  private async executeRouterJob(input: {
    currentTarget: import('../modules/network/dao/NetworkActionDao.js').CustomerNetworkTargetRow;
    routerKode: string;
    username: string;
    actionType: SupportedWorkerAction;
    targetProfile: string | null;
    macAddress: string | null;
    idempotencyKey: string;
    job: QueuedJobRecord;
    data: Record<string, unknown>;
    now: Date;
  }): Promise<NetworkJobResult> {
    const {
      currentTarget,
      routerKode,
      username,
      actionType,
      targetProfile,
      macAddress,
      idempotencyKey,
      job,
      data,
      now,
    } = input;
    const customerId = currentTarget.customer_id;

    return this.deps.limiter.withRouterConcurrency(
      routerKode,
      currentTarget.max_concurrent_jobs,
      async () => {
        const state: { jobId: bigint | null; attempts: number } = {
          jobId: null,
          attempts: 1,
        };
        const maxAttempts = 5;

        try {
          return await this.runRouterAction({
            currentTarget,
            routerKode,
            username,
            actionType,
            targetProfile,
            macAddress,
            idempotencyKey,
            job,
            data,
            now,
            onJobStarted: (id, currentAttempts) => {
              state.jobId = id;
              state.attempts = currentAttempts;
            },
          });
        } catch (err) {
          const message = this.sanitizeErrorMessage(
            err instanceof Error ? err.message : String(err),
          );
          const errorCode = /timeout/i.test(message)
            ? 'ROUTER_TIMEOUT'
            : /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET/i.test(message)
              ? 'ROUTER_UNREACHABLE'
              : /rejected|unknown|no such|invalid/i.test(message)
                ? 'ROUTER_REJECTED'
                : 'ROUTER_ERROR';

          const failedJobId = state.jobId;

          this.deps.logger.error({
            msg: 'network_job_failed',
            job_id: job.jobId,
            customer_id: customerId.toString(),
            router_kode: routerKode,
            action_job_id: failedJobId === null ? null : failedJobId.toString(),
            error_code: errorCode,
            error: message,
          });

          if (failedJobId !== null) {
            await withTransaction(this.deps.pool, async (client) => {
              const dao = new NetworkActionDao(client);
              await dao.markFailed({
                jobId: failedJobId,
                attempts: state.attempts,
                maxAttempts,
                errorCode,
                errorMessage: message,
                now,
              });
            });
          }

          throw err;
        }
      },
    );
  }

  private async runRouterAction(input: {
    currentTarget: import('../modules/network/dao/NetworkActionDao.js').CustomerNetworkTargetRow;
    routerKode: string;
    username: string;
    actionType: SupportedWorkerAction;
    targetProfile: string | null;
    macAddress: string | null;
    idempotencyKey: string;
    job: QueuedJobRecord;
    data: Record<string, unknown>;
    now: Date;
    onJobStarted: (jobId: bigint, attempts: number) => void;
  }): Promise<NetworkJobResult> {
    const {
      currentTarget,
      routerKode,
      username,
      actionType,
      targetProfile,
      macAddress,
      idempotencyKey,
      job,
      data,
      now,
      onJobStarted,
    } = input;
    const customerId = currentTarget.customer_id;

    let actionJobId: bigint | null = null;
    let attempts = 1;

    const initResult = await withTransaction(this.deps.pool, async (client) => {
      const dao = new NetworkActionDao(client);
      return dao.ensureAndStartJob({
        jobRef: `NAJ-${job.jobId.slice(0, 40)}`,
        actionType,
        customerId,
        networkRouterId: currentTarget.router_id,
        targetProfile,
        idempotencyKey,
        bullJobId: job.jobId,
        source: (data['trigger'] as string) || 'payment_webhook',
        payload: data,
        now,
      });
    });

    actionJobId = initResult.job.id;
    attempts = initResult.job.attempts;
    onJobStarted(actionJobId, attempts);

    if (initResult.alreadyTerminal) {
      this.deps.logger.info({
        msg: 'network_job_already_terminal',
        job_id: job.jobId,
        action_status: initResult.job.action_status,
      });
      return {
        status: initResult.job.action_status === 'succeeded' ? 'succeeded' : 'skipped',
        customerId,
        routerKode,
        targetProfile,
        previousProfile: initResult.job.previous_profile,
        reason: 'already_terminal',
      };
    }

    await this.deps.limiter.waitForRouterSlot({
      kode: routerKode,
      rateLimitPerSec: currentTarget.rate_limit_per_sec,
      maxConcurrentJobs: currentTarget.max_concurrent_jobs,
      minWriteIntervalMs: currentTarget.min_write_interval_ms,
      lastCpuLoadPct: currentTarget.last_cpu_load_pct,
    });

    const session = await this.deps.transport.openSession(routerKode);
    try {
      const secret = await session.getPppSecret(username);
      const previousProfile = secret ? secret.profile : null;

      if (actionType === 'deprovision') {
        await session.kickActiveSession(username);

        if (!secret) {
          await withTransaction(this.deps.pool, async (client) => {
            const dao = new NetworkActionDao(client);
            await dao.markSkipped(actionJobId!, 'secret_already_removed', null, now);
          });
          return {
            status: 'skipped',
            customerId,
            routerKode,
            targetProfile: null,
            previousProfile: null,
            reason: 'secret_already_removed',
          };
        }

        await session.removePppSecret(username);

        await withTransaction(this.deps.pool, async (client) => {
          const dao = new NetworkActionDao(client);
          await dao.markSucceeded(actionJobId!, previousProfile, now);
        });

        this.deps.logger.info({
          msg: 'network_deprovision_succeeded',
          customer_id: customerId.toString(),
          router: routerKode,
          username,
          previous: previousProfile,
        });

        return {
          status: 'succeeded',
          customerId,
          routerKode,
          targetProfile: null,
          previousProfile,
        };
      }

      if (actionType === 'mac_bind') {
        if (!macAddress || macAddress.trim() === '') {
          await withTransaction(this.deps.pool, async (client) => {
            const dao = new NetworkActionDao(client);
            await dao.markSkipped(actionJobId!, 'missing_mac_address', previousProfile, now);
          });
          return {
            status: 'skipped',
            customerId,
            routerKode,
            targetProfile,
            previousProfile,
            reason: 'missing_mac_address',
          };
        }
        const normalizedMac = macAddress.trim().toUpperCase();
        if (secret && secret.callerIdMac === normalizedMac) {
          await withTransaction(this.deps.pool, async (client) => {
            const dao = new NetworkActionDao(client);
            await dao.markSkipped(actionJobId!, 'mac_already_bound', previousProfile, now);
          });
          return {
            status: 'skipped',
            customerId,
            routerKode,
            targetProfile,
            previousProfile,
            reason: 'mac_already_bound',
          };
        }
        await session.setPppCallerId(username, normalizedMac);
        await withTransaction(this.deps.pool, async (client) => {
          const dao = new NetworkActionDao(client);
          await dao.recordCustomerMacLocked(customerId, now);
          await dao.markSucceeded(actionJobId!, previousProfile, now);
        });
        return {
          status: 'succeeded',
          customerId,
          routerKode,
          targetProfile,
          previousProfile,
        };
      }

      if (actionType === 'provision') {
        const resolvedTargetProfile = targetProfile ?? 'DEFAULT-PLAN';
        const innerPayload =
          data['payload'] && typeof data['payload'] === 'object'
            ? (data['payload'] as Record<string, unknown>)
            : data;

        const pppPassword =
          (typeof innerPayload['pppoePassword'] === 'string' && innerPayload['pppoePassword']) ||
          (typeof data['pppoePassword'] === 'string' && data['pppoePassword']) ||
          username;

        const defaultComment = currentTarget.plan_nama
          ? `${currentTarget.full_name} - ${currentTarget.plan_nama}`
          : currentTarget.full_name;
        const resolvedComment =
          (typeof innerPayload['comment'] === 'string' && innerPayload['comment'].trim()) ||
          (typeof data['comment'] === 'string' && data['comment'].trim()) ||
          defaultComment;

        const commentMatches = !secret || (secret.comment ?? '') === resolvedComment;
        if (secret && secret.profile === resolvedTargetProfile && !secret.disabled && commentMatches) {
          await withTransaction(this.deps.pool, async (client) => {
            const dao = new NetworkActionDao(client);
            await dao.markSkipped(actionJobId!, 'already_provisioned', previousProfile, now);
          });
          return {
            status: 'skipped',
            customerId,
            routerKode,
            targetProfile: resolvedTargetProfile,
            previousProfile,
            reason: 'already_provisioned',
          };
        }

        await session.provisionPppSecret({
          username,
          passwordRef: pppPassword,
          profile: resolvedTargetProfile,
          comment: resolvedComment,
        });

        await withTransaction(this.deps.pool, async (client) => {
          const dao = new NetworkActionDao(client);
          await dao.markSucceeded(actionJobId!, previousProfile, now);
        });
        return {
          status: 'succeeded',
          customerId,
          routerKode,
          targetProfile: resolvedTargetProfile,
          previousProfile,
        };
      }

      const resolvedTargetProfile = targetProfile ?? 'DEFAULT-PLAN';
      if (secret && secret.profile === resolvedTargetProfile) {
        await withTransaction(this.deps.pool, async (client) => {
          const dao = new NetworkActionDao(client);
          await dao.markSkipped(actionJobId!, 'profile_already_matches', previousProfile, now);
        });
        return {
          status: 'skipped',
          customerId,
          routerKode,
          targetProfile: resolvedTargetProfile,
          previousProfile,
          reason: 'profile_already_matches',
        };
      }

      await session.setPppSecretProfile(username, resolvedTargetProfile);
      await session.kickActiveSession(username);

      await withTransaction(this.deps.pool, async (client) => {
        const dao = new NetworkActionDao(client);
        await dao.markSucceeded(actionJobId!, previousProfile, now);
      });

      this.deps.logger.info({
        msg: 'network_action_succeeded',
        action: actionType,
        customer_id: customerId.toString(),
        router: routerKode,
        profile: resolvedTargetProfile,
        previous: previousProfile,
      });

      return {
        status: 'succeeded',
        customerId,
        routerKode,
        targetProfile: resolvedTargetProfile,
        previousProfile,
      };
    } finally {
      await session.close();
    }
  }

  async probeRouterHealth(routerId: bigint, customNow?: Date): Promise<NetworkJobResult> {
    const now = customNow ?? this.clock.now();
    let router: import('../modules/network/dao/NetworkActionDao.js').NetworkRouterRow | null = null;
    await withTransaction(this.deps.pool, async (client) => {
      const dao = new NetworkActionDao(client);
      router = await dao.findRouterById(routerId);
    });

    if (!router) {
      return { status: 'skipped', routerKode: null, reason: 'router_not_found' };
    }

    const r = router as import('../modules/network/dao/NetworkActionDao.js').NetworkRouterRow;
    if (this.killSwitchActive || !r.is_active) {
      return { status: 'skipped', routerKode: r.kode, reason: 'kill_switch_active' };
    }

    return this.deps.limiter.withRouterConcurrency(r.kode, r.max_concurrent_jobs, async () => {
      const session = await this.deps.transport.openSession(r.kode);
      try {
        const resource = await session.probeResource();
        const healthStatus = resource.cpuLoadPct > 70 ? 'degraded' : 'healthy';
        await withTransaction(this.deps.pool, async (client) => {
          const dao = new NetworkActionDao(client);
          await dao.updateRouterHealth({
            routerId: r.id,
            cpuLoadPct: resource.cpuLoadPct,
            rosVersion: resource.version,
            model: resource.boardName,
            healthStatus,
            now,
          });
        });
        return {
          status: 'succeeded',
          routerKode: r.kode,
        };
      } finally {
        await session.close();
      }
    });
  }

  async reconcileRouter(
    routerId: bigint,
    customNow?: Date,
  ): Promise<{
    routerKode: string | null;
    checkedCustomers: number;
    driftsFound: number;
    reconcileEventsQueued: number;
  }> {
    const now = customNow ?? this.clock.now();
    let router: import('../modules/network/dao/NetworkActionDao.js').NetworkRouterRow | null = null;
    let dbCustomers: Array<{
      customer_id: bigint;
      customer_code: string;
      pppoe_username: string;
      isolate_status: string;
      expected_profile: string;
    }> = [];

    await withTransaction(this.deps.pool, async (client) => {
      const dao = new NetworkActionDao(client);
      router = await dao.findRouterById(routerId);
      if (router) {
        dbCustomers = await dao.listRouterCustomersForReconcile(routerId);
      }
    });

    if (!router) {
      return { routerKode: null, checkedCustomers: 0, driftsFound: 0, reconcileEventsQueued: 0 };
    }

    const r = router as import('../modules/network/dao/NetworkActionDao.js').NetworkRouterRow;
    if (this.killSwitchActive || !r.is_active) {
      return {
        routerKode: r.kode,
        checkedCustomers: dbCustomers.length,
        driftsFound: 0,
        reconcileEventsQueued: 0,
      };
    }

    const secrets = await this.deps.limiter.withRouterConcurrency(
      r.kode,
      r.max_concurrent_jobs,
      async () => {
        const session = await this.deps.transport.openSession(r.kode);
        try {
          return await session.listPppSecrets();
        } finally {
          await session.close();
        }
      },
    );

    const secretMap = new Map(secrets.map((s) => [s.username, s]));
    const drifts: Array<{
      customerId: bigint;
      eventType: string;
      dedupeKey: string;
      expectedProfile: string;
    }> = [];

    const dateTag = now.toISOString().slice(0, 10);
    for (const c of dbCustomers) {
      const actual = secretMap.get(c.pppoe_username);
      if (!actual) {
        drifts.push({
          customerId: c.customer_id,
          eventType: 'network.provision.requested',
          dedupeKey: `reconcile:provision:${c.customer_id}:${dateTag}`,
          expectedProfile: c.expected_profile,
        });
      } else if (actual.profile !== c.expected_profile) {
        const eventType =
          c.expected_profile === 'ISOLIR'
            ? 'network.isolate.requested'
            : 'network.unisolate.requested';
        drifts.push({
          customerId: c.customer_id,
          eventType,
          dedupeKey: `reconcile:${c.expected_profile}:${c.customer_id}:${dateTag}`,
          expectedProfile: c.expected_profile,
        });
      }
    }

    if (drifts.length > 0) {
      await withTransaction(this.deps.pool, async (client) => {
        for (const d of drifts) {
          await client.query(
            `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json)
             VALUES ('customer', $1, $2, 'network', $3, $4::jsonb)
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
            [
              d.customerId,
              d.eventType,
              d.dedupeKey,
              JSON.stringify({
                customerId: d.customerId.toString(),
                trigger: 'reconciler',
                expectedProfile: d.expectedProfile,
              }),
            ],
          );
        }
      });
    }

    return {
      routerKode: r.kode,
      checkedCustomers: dbCustomers.length,
      driftsFound: drifts.length,
      reconcileEventsQueued: drifts.length,
    };
  }
}