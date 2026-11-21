/**
 * Regresi: InMemoryQueueBroker tidak boleh memblokir job lain ketika satu job
 * gagal (bug produksi 2026-11-16: job lama yang selalu gagal membuat event
 * provision baru tidak pernah diproses sehingga `network_action_jobs` kosong).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_IN_MEMORY_MAX_ATTEMPTS,
  InMemoryQueueBroker,
  QUEUE_NAMES,
} from '../../src/queues/contracts.js';

function addJob(broker: InMemoryQueueBroker, jobId: string): Promise<unknown> {
  return broker.add(
    QUEUE_NAMES.NETWORK,
    'network.provision.requested',
    { customerId: jobId },
    { jobId },
  );
}

describe('InMemoryQueueBroker — drainQueue (regresi)', () => {
  it('job yang gagal tidak memblokir job di belakangnya', async () => {
    const broker = new InMemoryQueueBroker();
    await addJob(broker, 'job-old-failing');
    await addJob(broker, 'job-new-1');
    await addJob(broker, 'job-new-2');

    const processed: string[] = [];
    broker.registerWorker(QUEUE_NAMES.NETWORK, async (job) => {
      processed.push(job.jobId);
      if (job.jobId === 'job-old-failing') {
        throw new Error('RouterOS command rejected: simulated failure');
      }
    });

    const drained = await broker.drainQueue(QUEUE_NAMES.NETWORK);

    assert.equal(drained, 3, 'ketiga job harus dicoba pada drain pertama');
    assert.deepEqual(processed, ['job-old-failing', 'job-new-1', 'job-new-2']);
    assert.equal(broker.getJobCount(QUEUE_NAMES.NETWORK), 1, 'hanya job gagal yang dikembalikan');
    assert.equal(broker.getFailureCount('job-old-failing'), 1);
  });

  it('job sukses dilepas dari antrean sehingga tidak diproses ulang setiap drain', async () => {
    const broker = new InMemoryQueueBroker();
    await addJob(broker, 'job-ok');

    let calls = 0;
    broker.registerWorker(QUEUE_NAMES.NETWORK, async () => {
      calls += 1;
    });

    await broker.drainQueue(QUEUE_NAMES.NETWORK);
    await broker.drainQueue(QUEUE_NAMES.NETWORK);
    await broker.drainQueue(QUEUE_NAMES.NETWORK);

    assert.equal(calls, 1, 'job sukses tidak boleh dieksekusi berulang');
    assert.equal(broker.getJobCount(QUEUE_NAMES.NETWORK), 0);
  });

  it('job yang selalu gagal dibuang setelah maxAttempts (dead-letter lokal)', async () => {
    const broker = new InMemoryQueueBroker(2);
    await addJob(broker, 'job-poison');

    let calls = 0;
    broker.registerWorker(QUEUE_NAMES.NETWORK, async () => {
      calls += 1;
      throw new Error('always fails');
    });

    for (let i = 0; i < 5; i += 1) {
      await broker.drainQueue(QUEUE_NAMES.NETWORK);
    }

    assert.equal(calls, DEFAULT_IN_MEMORY_MAX_ATTEMPTS - 1, 'dicoba tepat maxAttempts kali');
    assert.equal(broker.getJobCount(QUEUE_NAMES.NETWORK), 0, 'tidak berputar selamanya');
  });

  it('drainQueue tidak melempar error milik handler', async () => {
    const broker = new InMemoryQueueBroker();
    await addJob(broker, 'job-throws');
    broker.registerWorker(QUEUE_NAMES.NETWORK, async () => {
      throw new Error('boom');
    });

    await assert.doesNotReject(() => broker.drainQueue(QUEUE_NAMES.NETWORK));
  });

  it('drainQueue mengembalikan 0 bila antrean kosong atau tanpa handler', async () => {
    const broker = new InMemoryQueueBroker();
    assert.equal(await broker.drainQueue(QUEUE_NAMES.NETWORK), 0);

    await addJob(broker, 'job-no-handler');
    assert.equal(await broker.drainQueue(QUEUE_NAMES.WHATSAPP), 0);
    assert.equal(broker.getJobCount(QUEUE_NAMES.NETWORK), 1);
  });
});
