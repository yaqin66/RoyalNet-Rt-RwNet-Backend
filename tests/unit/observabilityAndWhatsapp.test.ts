import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createLogger } from '../../src/core/logger.js';
import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import { FakeWhatsappGateway } from '../../src/integrations/whatsapp/FakeWhatsappGateway.js';
import { ObservabilityService } from '../../src/modules/observability/services/ObservabilityService.js';
import { QUEUE_NAMES } from '../../src/queues/contracts.js';
import { WhatsappWorker } from '../../src/workers/whatsapp.worker.js';

describe('Fase 10 — WhatsApp Worker', () => {
  const logger = createLogger({ level: 'fatal', sink: () => undefined });

  it('mengisi template variabel & kirim sukses via gateway', async () => {
    let markedSent = false;
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string, values: readonly unknown[] = []) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM notification_templates')) {
              return {
                rows: [{
                  id: 1n,
                  kode: 'invoice_paid',
                  channel: 'whatsapp',
                  event_key: 'invoice_paid',
                  subject: 'Resi',
                  body: 'Halo {{nama}}, invoice {{invoice_number}} lunas.',
                  variables_json: ['nama', 'invoice_number'],
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('FROM whatsapp_devices')) {
              return {
                rows: [{
                  id: 10n,
                  kode: 'wa_bot',
                  nama: 'Bot',
                  device_mode: 'baileys',
                  session_status: 'connected',
                  phone_number: '08120000',
                  daily_limit: 500,
                  daily_used: 10,
                  rate_per_minute: 20,
                  is_default: true,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('INSERT INTO whatsapp_message_logs')) {
              return {
                rows: [{
                  id: 101n,
                  message_ref: String(values[0]),
                  device_id: 10n,
                  template_id: 1n,
                  event_key: 'invoice_paid',
                  recipient_phone: String(values[4]),
                  recipient_name: 'Budi',
                  body_preview: String(values[6]),
                  message_status: 'processing',
                  provider_message_id: null,
                  attempt_count: 1,
                  sent_at: null,
                  failed_at: null,
                  created_at: '2026-11-11T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes("SET message_status      = 'sent'")) {
              markedSent = true;
              return { rows: [], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const gateway = new FakeWhatsappGateway();
    const worker = new WhatsappWorker({ pool, gateway, logger });

    const res = await worker.processJob({
      jobId: 'paid:inv:101',
      queueName: QUEUE_NAMES.WHATSAPP,
      eventName: 'notif.invoice_paid',
      data: {
        recipientPhone: '081234567890',
        recipientName: 'Budi Santoso',
        invoiceNumber: 'INV-202611-001',
      },
      enqueuedAt: new Date(),
    });

    assert.equal(res.status, 'sent');
    assert.equal(markedSent, true);
    assert.equal(gateway.getSentMessages().length, 1);
    assert.ok(gateway.getSentMessages()[0]!.body.includes('Budi Santoso'));
  });

  it('kegagalan gateway -> status failed di message_logs', async () => {
    let markedFailed = false;
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string, values: readonly unknown[] = []) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM notification_templates')) {
              return {
                rows: [{
                  id: 1n,
                  kode: 'ticket_created',
                  channel: 'whatsapp',
                  event_key: 'ticket_created',
                  subject: 'Tiket',
                  body: 'Tiket {{ticket_number}} dibuat.',
                  variables_json: ['ticket_number'],
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('FROM whatsapp_devices')) return { rows: [] as unknown as R[], rowCount: 0 };
            if (text.includes('INSERT INTO whatsapp_message_logs')) {
              return {
                rows: [{
                  id: 202n,
                  message_ref: String(values[0]),
                  device_id: null,
                  template_id: 1n,
                  event_key: 'ticket_created',
                  recipient_phone: '081299990000',
                  recipient_name: 'Teknisi',
                  body_preview: 'preview',
                  message_status: 'processing',
                  provider_message_id: null,
                  attempt_count: 1,
                  sent_at: null,
                  failed_at: null,
                  created_at: '2026-11-11T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes("SET message_status    = 'failed'")) {
              markedFailed = true;
              return { rows: [], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const gateway = new FakeWhatsappGateway();
    gateway.setFailure(true, 'Koneksi WA terputus');
    const worker = new WhatsappWorker({ pool, gateway, logger });

    const res = await worker.processJob({
      jobId: 'tkt:notif:77',
      queueName: QUEUE_NAMES.WHATSAPP,
      eventName: 'notif.ticket_created',
      data: { recipientPhone: '081299990000', ticketNumber: 'TKT-77' },
      enqueuedAt: new Date(),
    });

    assert.equal(res.status, 'failed');
    assert.equal(markedFailed, true);
    assert.equal(res.reason, 'Koneksi WA terputus');
  });
});

describe('Fase 10 — Observability & System Metrics Service', () => {
  it('getMetrics mengumpulkan laporan metrik sistem & menentukan overall health', async () => {
    const fakeClient = {
      async query<R extends object>(text: string) {
        if (text.includes('isolate_status AS status')) {
          return {
            rows: [{ status: 'normal', cnt: 120 }, { status: 'pppoe_profile', cnt: 15 }] as unknown as R[],
            rowCount: 2,
          };
        }
        if (text.includes('publish_state AS state')) {
          return {
            rows: [{ state: 'published', cnt: 350 }, { state: 'pending', cnt: 2 }] as unknown as R[],
            rowCount: 2,
          };
        }
        if (text.includes('action_status AS status')) {
          return {
            rows: [{ status: 'succeeded', cnt: 280 }] as unknown as R[],
            rowCount: 1,
          };
        }
        if (text.includes('FROM invoices')) return { rows: [{ cnt: 18 }] as unknown as R[], rowCount: 1 };
        if (text.includes('FROM trouble_tickets')) return { rows: [{ cnt: 3 }] as unknown as R[], rowCount: 1 };
        if (text.includes('message_status AS status')) {
          return { rows: [{ status: 'sent', cnt: 410 }] as unknown as R[], rowCount: 1 };
        }
        if (text.includes('SELECT count(*)::int FROM network_routers')) {
          return {
            rows: [{ routers_cnt: 2, routers_degraded: 0, olts_cnt: 1 }] as unknown as R[],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    const service = new ObservabilityService(fakeClient);
    const report = await service.getMetrics();

    assert.equal(report.overallHealth, 'healthy');
    assert.equal(report.counts.customersActive, 135);
    assert.equal(report.counts.customersIsolated, 15);
    assert.equal(report.counts.outboxPending, 2);
    assert.equal(report.counts.outboxFailedDeadLetter, 0);
    assert.equal(report.counts.invoicesUnpaid, 18);
    assert.equal(report.counts.ticketsOpen, 3);
    assert.equal(report.counts.whatsappSent, 410);
    assert.equal(report.infrastructure.routersTotal, 2);
    assert.equal(report.infrastructure.routersDegraded, 0);
  });
});

