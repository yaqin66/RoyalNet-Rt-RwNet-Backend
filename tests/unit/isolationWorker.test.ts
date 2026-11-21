import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Pool } from 'pg';

import type { Logger } from '../../src/core/logger.js';
import { IsolationWorker } from '../../src/workers/isolation.worker.js';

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

function fakePool(candidates: Array<{
  customer_id: string;
  customer_code: string;
  network_router_id: string | null;
  pppoe_username: string | null;
  invoice_id: string | null;
  invoice_number: string;
  due_date: string;
  days_overdue: number;
}>) {
  const calls: QueryCall[] = [];
  const query = async (text: string, params?: unknown[]) => {
    calls.push({ text, params });
    if (text.includes('FROM v_isolate_candidates')) {
      const graceDays = Number(params?.[0] ?? 1);
      const matched = candidates.filter((c) => c.days_overdue >= graceDays);
      return { rows: matched, rowCount: matched.length };
    }
    if (text.includes('SELECT p.mikrotik_profile_name')) {
      return { rows: [{ mikrotik_profile_name: 'default-plan' }], rowCount: 1 };
    }
    if (text.includes('UPDATE customers')) {
      return { rows: [{ id: '101' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  const client = {
    query: query as any,
    release: () => undefined,
  };

  const pool = {
    query: query as any,
    connect: async () => client,
  } as unknown as Pool;

  return { pool, calls };
}

describe('IsolationWorker (Unit Test)', () => {
  it('mengisolir pelanggan yang melewati batas grace period (lewat 1 hari)', async () => {
    const { pool, calls } = fakePool([
      {
        customer_id: '101',
        customer_code: 'RN101',
        network_router_id: '3',
        pppoe_username: 'budi_net',
        invoice_id: '501',
        invoice_number: 'INV-202611-0501',
        due_date: '2026-11-14',
        days_overdue: 2, // Lewat 2 hari (> graceDays=1)
      },
    ]);

    const worker = new IsolationWorker({
      pool,
      logger: silentLogger,
      graceDays: 1,
    });

    const result = await worker.runOnce();

    assert.equal(result.examined, 1);
    assert.equal(result.isolated, 1);

    // Cek UPDATE customers
    const updateCall = calls.find((c) => c.text.includes('UPDATE customers'));
    assert.ok(updateCall, 'Harus ada query UPDATE customers');
    assert.ok(updateCall.text.includes("isolate_status   = 'pppoe_profile'"));

    // Cek INSERT isolation_suspensions
    const suspCall = calls.find((c) => c.text.includes('INSERT INTO isolation_suspensions'));
    assert.ok(suspCall, 'Harus mencatat ke isolation_suspensions');
    assert.deepEqual(suspCall.params?.[0], 101n);
    assert.equal(suspCall.params?.[3], 'ISOLIR');

    // Cek INSERT outbox_events
    const outboxCall = calls.find((c) => c.text.includes('INSERT INTO outbox_events'));
    assert.ok(outboxCall, 'Harus mencatat event ke outbox_events');
    assert.equal(outboxCall.params?.[1], 'isolate:101:2026-11-14');
  });

  it('tidak mengisolir pelanggan yang belum melewati batas grace period', async () => {
    const { pool, calls } = fakePool([
      {
        customer_id: '102',
        customer_code: 'RN102',
        network_router_id: '3',
        pppoe_username: 'siti_net',
        invoice_id: '502',
        invoice_number: 'INV-202611-0502',
        due_date: '2026-11-15',
        days_overdue: 0, // Masih hari jatuh tempo, belum lewat grace
      },
    ]);

    const worker = new IsolationWorker({
      pool,
      logger: silentLogger,
      graceDays: 1,
    });

    const result = await worker.runOnce();

    assert.equal(result.examined, 0);
    assert.equal(result.isolated, 0);

    const updateCall = calls.find((c) => c.text.includes('UPDATE customers'));
    assert.equal(updateCall, undefined);
  });
});
