/**
 * FakeMikroTikTransport (Fase 6 — Integrasi Palsu RouterOS API)
 */

export interface PppSecretState {
  readonly username: string;
  profile: string;
  disabled: boolean;
  callerIdMac: string | null;
  comment?: string | null;
}

export interface PppActiveSessionState {
  readonly id: string;
  readonly username: string;
  readonly service: string;
  readonly callerIdMac: string | null;
  readonly address: string | null;
  readonly uptime: string;
  readonly bytesIn?: bigint | undefined;
  readonly bytesOut?: bigint | undefined;
}

export interface InterfaceTrafficInfo {
  readonly interfaceName: string;
  readonly rxBps: bigint;
  readonly txBps: bigint;
}

export interface RouterResourceInfo {
  readonly boardName: string;
  readonly version: string;
  readonly cpuLoadPct: number;
  readonly uptime: string;
}

export interface MikroTikCommandLog {
  readonly routerKode: string;
  readonly command: string;
  readonly params: Record<string, string>;
  readonly timestamp: number;
}

export interface MikroTikSession {
  readonly routerKode: string;
  isClosed(): boolean;
  probeResource(): Promise<RouterResourceInfo>;
  getPppSecret(username: string): Promise<PppSecretState | null>;
  listPppSecrets(): Promise<PppSecretState[]>;
  listPppActiveSessions(): Promise<PppActiveSessionState[]>;
  provisionPppSecret(input: {
    username: string;
    passwordRef: string;
    profile: string;
    comment?: string | undefined;
  }): Promise<'created' | 'updated'>;
  removePppSecret(username: string): Promise<boolean>;
  setPppCallerId(username: string, macAddress: string): Promise<void>;
  setPppSecretProfile(username: string, profile: string): Promise<void>;
  setPppSecretDisabled(username: string, disabled: boolean): Promise<void>;
  kickActiveSession(username: string): Promise<boolean>;
  monitorInterfaceTraffic(interfaceName: string): Promise<InterfaceTrafficInfo>;
  close(): Promise<void>;
}

export interface MikroTikTransport {
  openSession(routerKode: string): Promise<MikroTikSession>;
}

export class FakeMikroTikTransport implements MikroTikTransport {
  private readonly secretsByRouter = new Map<string, Map<string, PppSecretState>>();
  private readonly activeSessionsByRouter = new Map<string, Set<string>>();
  private readonly resourceByRouter = new Map<string, RouterResourceInfo>();
  private readonly commandLogs: MikroTikCommandLog[] = [];
  private readonly failingRouters = new Set<string>();
  private openSessionCount = 0;
  private totalSessionsOpened = 0;
  private totalSessionsClosed = 0;

  seedResource(routerKode: string, resource: RouterResourceInfo): void {
    this.resourceByRouter.set(routerKode, { ...resource });
  }

  seedSecret(routerKode: string, secret: PppSecretState, isOnline = true): void {
    let map = this.secretsByRouter.get(routerKode);
    if (!map) {
      map = new Map();
      this.secretsByRouter.set(routerKode, map);
    }
    map.set(secret.username, { ...secret });

    let online = this.activeSessionsByRouter.get(routerKode);
    if (!online) {
      online = new Set();
      this.activeSessionsByRouter.set(routerKode, online);
    }
    if (isOnline) {
      online.add(secret.username);
    }
  }

  getSecretState(routerKode: string, username: string): PppSecretState | null {
    return this.secretsByRouter.get(routerKode)?.get(username) ?? null;
  }

  setRouterFailure(routerKode: string, shouldFail: boolean): void {
    if (shouldFail) {
      this.failingRouters.add(routerKode);
    } else {
      this.failingRouters.delete(routerKode);
    }
  }

  getCommandLogs(): readonly MikroTikCommandLog[] {
    return this.commandLogs;
  }

  getSessionStats(): {
    openSessions: number;
    totalOpened: number;
    totalClosed: number;
  } {
    return {
      openSessions: this.openSessionCount,
      totalOpened: this.totalSessionsOpened,
      totalClosed: this.totalSessionsClosed,
    };
  }

  async openSession(routerKode: string): Promise<MikroTikSession> {
    if (this.failingRouters.has(routerKode)) {
      throw new Error(`ETIMEDOUT: RouterOS ${routerKode} unreachable`);
    }

    this.openSessionCount += 1;
    this.totalSessionsOpened += 1;
    let closed = false;

    this.commandLogs.push({
      routerKode,
      command: '/login',
      params: {},
      timestamp: Date.now(),
    });

    const ensureOpen = (): void => {
      if (closed) {
        throw new Error(`RouterOS session for ${routerKode} already closed`);
      }
      if (this.failingRouters.has(routerKode)) {
        throw new Error(`ECONNRESET: RouterOS ${routerKode} connection lost`);
      }
    };

    return {
      routerKode,
      isClosed: () => closed,

      probeResource: async (): Promise<RouterResourceInfo> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/system/resource/print',
          params: {},
          timestamp: Date.now(),
        });
        return (
          this.resourceByRouter.get(routerKode) ?? {
            boardName: 'CCR2004-1G-12S+2XS',
            version: '7.15.3 (stable)',
            cpuLoadPct: 12,
            uptime: '14d06:22:10',
          }
        );
      },

      getPppSecret: async (username: string): Promise<PppSecretState | null> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/print',
          params: { '?name': username },
          timestamp: Date.now(),
        });
        const map = this.secretsByRouter.get(routerKode);
        const found = map?.get(username);
        return found ? { ...found } : null;
      },

      listPppSecrets: async (): Promise<PppSecretState[]> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/print',
          params: {},
          timestamp: Date.now(),
        });
        const map = this.secretsByRouter.get(routerKode);
        if (!map) return [];
        return Array.from(map.values()).map((s) => ({ ...s }));
      },

      listPppActiveSessions: async (): Promise<PppActiveSessionState[]> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/active/print',
          params: {},
          timestamp: Date.now(),
        });
        const online = this.activeSessionsByRouter.get(routerKode);
        if (!online) return [];
        return Array.from(online.values()).map((u, idx) => ({
          id: `*${idx + 1}`,
          username: u,
          service: 'pppoe',
          callerIdMac: 'AA:BB:CC:DD:EE:FF',
          address: '10.10.10.100',
          uptime: '1h23m',
          bytesIn: 104857600n,
          bytesOut: 524288000n,
        }));
      },

      provisionPppSecret: async (input: {
        username: string;
        passwordRef: string;
        profile: string;
        comment?: string | undefined;
      }): Promise<'created' | 'updated'> => {
        ensureOpen();
        let map = this.secretsByRouter.get(routerKode);
        if (!map) {
          map = new Map();
          this.secretsByRouter.set(routerKode, map);
        }
        const existing = map.get(input.username);
        if (existing) {
          const setParams: Record<string, string> = {
            name: input.username,
            profile: input.profile,
          };
          if (input.comment !== undefined) {
            setParams['comment'] = input.comment;
            existing.comment = input.comment;
          }
          this.commandLogs.push({
            routerKode,
            command: '/ppp/secret/set',
            params: setParams,
            timestamp: Date.now(),
          });
          existing.profile = input.profile;
          existing.disabled = false;
          return 'updated';
        }
        const addParams: Record<string, string> = {
          name: input.username,
          profile: input.profile,
          service: 'pppoe',
        };
        if (input.comment !== undefined) {
          addParams['comment'] = input.comment;
        }
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/add',
          params: addParams,
          timestamp: Date.now(),
        });
        map.set(input.username, {
          username: input.username,
          profile: input.profile,
          disabled: false,
          callerIdMac: null,
          comment: input.comment ?? null,
        });
        return 'created';
      },

      removePppSecret: async (username: string): Promise<boolean> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/remove',
          params: { name: username },
          timestamp: Date.now(),
        });
        const map = this.secretsByRouter.get(routerKode);
        return map ? map.delete(username) : false;
      },

      setPppCallerId: async (username: string, macAddress: string): Promise<void> => {
        ensureOpen();
        const normalizedMac = macAddress.trim().toUpperCase();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/set',
          params: { name: username, 'caller-id': normalizedMac },
          timestamp: Date.now(),
        });
        let map = this.secretsByRouter.get(routerKode);
        if (!map) {
          map = new Map();
          this.secretsByRouter.set(routerKode, map);
        }
        const existing = map.get(username);
        if (existing) {
          existing.callerIdMac = normalizedMac;
        } else {
          map.set(username, {
            username,
            profile: 'DEFAULT-PLAN',
            disabled: false,
            callerIdMac: normalizedMac,
          });
        }
      },

      setPppSecretProfile: async (username: string, profile: string): Promise<void> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/set',
          params: { name: username, profile },
          timestamp: Date.now(),
        });
        let map = this.secretsByRouter.get(routerKode);
        if (!map) {
          map = new Map();
          this.secretsByRouter.set(routerKode, map);
        }
        const existing = map.get(username);
        if (existing) {
          existing.profile = profile;
        } else {
          map.set(username, {
            username,
            profile,
            disabled: false,
            callerIdMac: null,
          });
        }
      },

      setPppSecretDisabled: async (username: string, disabled: boolean): Promise<void> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/secret/set',
          params: { name: username, disabled: disabled ? 'yes' : 'no' },
          timestamp: Date.now(),
        });
        let map = this.secretsByRouter.get(routerKode);
        if (!map) {
          map = new Map();
          this.secretsByRouter.set(routerKode, map);
        }
        const existing = map.get(username);
        if (existing) {
          existing.disabled = disabled;
        }
      },

      kickActiveSession: async (username: string): Promise<boolean> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/ppp/active/remove',
          params: { name: username },
          timestamp: Date.now(),
        });
        const online = this.activeSessionsByRouter.get(routerKode);
        return online ? online.delete(username) : false;
      },

      monitorInterfaceTraffic: async (interfaceName: string): Promise<InterfaceTrafficInfo> => {
        ensureOpen();
        this.commandLogs.push({
          routerKode,
          command: '/interface/monitor-traffic',
          params: { interface: interfaceName, once: '' },
          timestamp: Date.now(),
        });
        return {
          interfaceName,
          rxBps: 15420000n,
          txBps: 2180000n,
        };
      },

      close: async (): Promise<void> => {
        if (closed) return;
        closed = true;
        this.openSessionCount -= 1;
        this.totalSessionsClosed += 1;
        this.commandLogs.push({
          routerKode,
          command: '/quit',
          params: {},
          timestamp: Date.now(),
        });
      },
    };
  }
}