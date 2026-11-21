import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Pool } from 'pg';

import type { Logger } from '../../src/core/logger.js';
import type {
  InterfaceTrafficInfo,
  MikroTikSession,
  MikroTikTransport,
  PppActiveSessionState,
} from '../../src/integrations/mikrotik/FakeMikroTikTransport.js';
import { TrafficSnapshotWorker } from '../../src/workers/trafficSnapshot.worker.js';

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

interface QueryCall {
  text: string;
  params: unknown[] | undefined;
}

/** Fake pool: mengembalikan router aktif untuk SELECT, dan merekam INSERT/DELETE. */
function fakePool(routers: { id: string; kode: string }[]) {
  const calls: QueryCall[] = [];
  const query = async (text: string, params?: unknown[]) => {
    calls.push({ text, params });
    if (text.includes('FROM network_routers')) {
      return { rows: routers, rowCount: routers.length };
    }
    return { rows: [], rowCount: 0 };
  };
  return { pool: { query } as unknown as Pool, calls };
}

/** Fake transport yang menghitung sesi dibuka/ditutup. */
function fakeTransport(
  sessions: PppActiveSessionState[],
  traffic: InterfaceTrafficInfo | null,
  options: { failOpen?: boolean } = {},
) {
  let opened = 0;
  let closed = 0;
  const transport: MikroTikTransport = {
    openSession: async (): Promise<MikroTikSession> => {
      if (options.failOpen) throw new Error('connect ECONNREFUSED');
      opened += 1;
      return {
        listPppActiveSessions: async () => sessions,
        monitorInterfaceTraffic: async (interfaceName: string) => {
          if (!traffic) throw new Error(`interface ${interfaceName} not found`);
          return traffic;
        },
        close: async () => {
          closed += 1;
        },
      } as unknown as MikroTikSession;
    },
  };
  return { transport, stats: () => ({ opened, closed }) };
}

describe('TrafficSnapshotWorker (fake pool + fake transport)', () => {
  it('menyimpan snapshot per sesi aktif dan menutup sesi di finally', async () => {
    const { pool, calls } = fakePool([{ id: '3', kode: 'router_ccr2004_core' }]);
    const { transport, stats } = fakeTransport(
      [
        { id: '*1', username: 'budi_net', service: 'pppoe', address: '10.10.0.2', callerIdMac: null, uptime: '1h' },
        { id: '*2', username: 'siti_net', service: 'pppoe', address: '10.10.0.3', callerIdMac: null, uptime: '2h' },
      ],
      { interfaceName: 'budi_net', rxBps: 12_500_000n, txBps: 1_200_000n },
    );

    const worker = new TrafficSnapshotWorker({ pool, transport, logger: silentLogger });
    const result = await worker.runOnce();

    assert.equal(result.routers, 1);
    assert.equal(result.rows, 2);

    const inserts = calls.filter((c) => c.text.includes('INSERT INTO traffic_snapshots'));
    assert.equal(inserts.length, 2);
    // Parameterized: bigint dikirim sebagai string, bukan template literal.
    assert.deepEqual(inserts[0]?.params, ['3', 'budi_net', '12500000', '1200000']);
    // Retensi dibersihkan dengan parameter jam, bukan interval literal.
    const cleanup = calls.find((c) => c.text.includes('DELETE FROM traffic_snapshots'));
    assert.ok(cleanup);
    assert.deepEqual(cleanup?.params, [168]);
    // Satu sesi dibuka, satu sesi ditutup (logout di finally).
    assert.deepEqual(stats(), { opened: 1, closed: 1 });
  });

  it('tidak menulis apa pun dan tidak melempar error bila router tidak bisa dihubungi', async () => {
    const { pool, calls } = fakePool([{ id: '3', kode: 'router_ccr2004_core' }]);
    const { transport } = fakeTransport([], null, { failOpen: true });

    const worker = new TrafficSnapshotWorker({ pool, transport, logger: silentLogger });
    const result = await worker.runOnce();

    assert.equal(result.rows, 0);
    assert.equal(calls.filter((c) => c.text.includes('INSERT INTO traffic_snapshots')).length, 0);
  });

  it('tetap menutup sesi walau monitor-traffic gagal di tengah jalan', async () => {
    const { pool } = fakePool([{ id: '3', kode: 'router_ccr2004_core' }]);
    const { transport, stats } = fakeTransport(
      [{ id: '*1', username: 'budi_net', service: 'pppoe', address: '10.10.0.2', callerIdMac: null, uptime: '1h' }],
      null, // monitorInterfaceTraffic selalu throw
    );

    const worker = new TrafficSnapshotWorker({ pool, transport, logger: silentLogger });
    const result = await worker.runOnce();

    assert.equal(result.rows, 0);
    assert.deepEqual(stats(), { opened: 1, closed: 1 });
  });

  it('membaca semua router aktif secara serial (bukan paralel ke router yang sama)', async () => {
    const { pool } = fakePool([
      { id: '1', kode: 'router_a' },
      { id: '2', kode: 'router_b' },
    ]);
    const { transport, stats } = fakeTransport(
      [{ id: '*3', username: 'x', service: 'pppoe', address: null, callerIdMac: null, uptime: '' }],
      { interfaceName: 'x', rxBps: 1_000n, txBps: 500n },
    );

    const worker = new TrafficSnapshotWorker({ pool, transport, logger: silentLogger });
    const result = await worker.runOnce();

    assert.equal(result.routers, 2);
    assert.equal(result.rows, 2);
    assert.deepEqual(stats(), { opened: 2, closed: 2 });
  });
});
