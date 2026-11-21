import type { Logger } from '../core/logger.js';
import type { Connectable, ReleasableClient } from '../core/database/transaction.js';
import { withTransaction } from '../core/database/transaction.js';
import type { WhatsappGateway } from '../integrations/whatsapp/FakeWhatsappGateway.js';
import { WhatsappDao } from '../modules/notifications/dao/WhatsappDao.js';
import type { QueuedJobRecord } from '../queues/contracts.js';

export interface WhatsappWorkerDeps {
  readonly pool: Connectable<ReleasableClient>;
  readonly gateway: WhatsappGateway;
  readonly logger: Logger;
}

const DEFAULT_FALLBACK_TEMPLATES: Record<string, string> = {
  welcome_customer: [
    'Halo *{{nama}}*, selamat datang di *RoyalNet*! 🌐',
    '',
    'Layanan internet Anda telah aktif dengan rincian berikut:',
    '• *Paket Layanan:* {{plan_name}}',
    '• *Masa Aktif s/d:* {{subscription_end_date}}',
    '• *Batas Toleransi Isolir:* {{isolate_date}}',
    '',
    '*Tagihan Bulanan Anda:*',
    '• *No. Invoice:* {{invoice_number}}',
    '• *Total Tagihan:* Rp {{amount}}',
    '• *Jatuh Tempo:* {{due_date}}',
    '',
    '*Akses Portal Pelanggan:*',
    '• *Kode Pelanggan:* {{customer_code}}',
    '• *Password Portal:* {{portal_password}}',
    '',
    'Link Portal Pelanggan:',
    '{{portal_url}}',
    '',
    'Silakan login menggunakan Kode Pelanggan dan Password di atas untuk melihat rincian tagihan & pemakaian internet Anda.',
  ].join('\n'),

  agent_commission: [
    'Halo *{{nama}}* ({{agent_business_name}}), 🎉',
    '',
    'Selamat! Pendaftaran pelanggan baru melalui Mitra Agen Anda telah berhasil:',
    '• *Nama Pelanggan:* {{customer_name}}',
    '• *ID Pelanggan:* {{customer_code}}',
    '• *Paket Layanan:* {{plan_name}}',
    '',
    '*Rincian Komisi Anda:*',
    '• *Fee Pendaftaran:* +Rp {{commission_amount}}',
    '• *Saldo Siap Tarik Saat Ini:* Rp {{available_balance}}',
    '',
    'Terima kasih telah bermitra bersama *RoyalNet*! 🚀',
  ].join('\n'),
};

export class WhatsappWorker {
  constructor(private readonly deps: WhatsappWorkerDeps) {}

  async processJob(job: QueuedJobRecord): Promise<{
    status: 'sent' | 'skipped' | 'failed';
    messageRef: string;
    recipientPhone?: string;
    reason?: string;
  }> {
    const rawData = job.data as {
      customerId?: string;
      recipientPhone?: string;
      recipientName?: string;
      customerCode?: string;
      portalPassword?: string;
      planName?: string;
      invoiceNumber?: string;
      amountIdr?: string;
      uniqueCode?: string;
      ticketNumber?: string;
      subscriptionStartDate?: string;
      subscriptionEndDate?: string;
      isolateDate?: string;
      dueDate?: string;
      agentBusinessName?: string;
      customerName?: string;
      commissionAmountIdr?: string;
      availableBalanceIdr?: string;
      payload?: Record<string, unknown>;
      [key: string]: unknown;
    };

    const data =
      rawData.payload && typeof rawData.payload === 'object'
        ? { ...rawData, ...rawData.payload }
        : rawData;

    const messageRef = `WA-${job.jobId.slice(0, 50)}`;
    const eventKey = job.eventName.replace(/^notif\./, '');
    const portalUrl = process.env['PORTAL_URL']?.trim() || 'http://localhost:5173/#portal';

    return withTransaction(this.deps.pool, async (client) => {
      const dao = new WhatsappDao(client);

      const template = await dao.findTemplateByEventKey(eventKey);
      let bodyText =
        template?.body ??
        DEFAULT_FALLBACK_TEMPLATES[eventKey] ??
        `Pemberitahuan RoyalNet: ${job.eventName}`;

      let phone = data.recipientPhone ? String(data.recipientPhone).trim() : '';
      let recipientName = data.recipientName ? String(data.recipientName).trim() : null;
      let customerCode = data.customerCode ? String(data.customerCode).trim() : '';

      if ((!phone || !customerCode) && data.customerId) {
        const custRes = await client.query<{
          phone: string;
          full_name: string;
          customer_code: string;
        }>(`SELECT phone, full_name, customer_code FROM customers WHERE id = $1`, [
          BigInt(String(data.customerId)),
        ]);
        if (custRes.rows[0]) {
          if (!phone) phone = custRes.rows[0].phone;
          if (!recipientName) recipientName = custRes.rows[0].full_name;
          if (!customerCode) customerCode = custRes.rows[0].customer_code;
        }
      }

      if (!phone || !/^\+?[0-9]{8,15}$/.test(phone)) {
        return {
          status: 'skipped',
          messageRef,
          reason: 'invalid_or_missing_phone',
        };
      }

      const vars: Record<string, string> = {
        nama: recipientName ?? 'Pelanggan',
        portal_url: portalUrl,
        customer_code: customerCode || '-',
        portal_password: data.portalPassword ? String(data.portalPassword) : '-',
        plan_name: data.planName ? String(data.planName) : '-',
        invoice_number: String(data.invoiceNumber ?? '-'),
        amount: data.amountIdr ? Number(data.amountIdr).toLocaleString('id-ID') : '0',
        unique_code: String(data.uniqueCode ?? '-'),
        ticket_number: String(data.ticketNumber ?? ''),
        subscription_start_date: String(data.subscriptionStartDate ?? '-'),
        subscription_end_date: String(data.subscriptionEndDate ?? '-'),
        isolate_date: String(data.isolateDate ?? '-'),
        due_date: String(data.dueDate ?? '-'),
        agent_business_name: String(data.agentBusinessName ?? '-'),
        customer_name: String(data.customerName ?? '-'),
        commission_amount: data.commissionAmountIdr
          ? Number(data.commissionAmountIdr).toLocaleString('id-ID')
          : '0',
        available_balance: data.availableBalanceIdr
          ? Number(data.availableBalanceIdr).toLocaleString('id-ID')
          : '0',
        payment_link: portalUrl,
      };

      for (const [key, val] of Object.entries(vars)) {
        bodyText = bodyText.replaceAll(`{{${key}}}`, val);
      }

      if (eventKey !== 'agent_commission' && !bodyText.includes(portalUrl)) {
        bodyText += `\n\nLink Portal Pelanggan:\n${portalUrl}`;
      }

      const device = await dao.findAvailableDevice();
      const deviceId = device ? device.id : null;
      const deviceKode = device ? device.kode : 'mock_gateway';

      const log = await dao.createMessageLog({
        messageRef,
        deviceId,
        templateId: template ? template.id : null,
        eventKey,
        recipientPhone: phone,
        recipientName,
        bodyPreview: bodyText,
        templateVars: vars,
      });

      if (!log) {
        return {
          status: 'skipped',
          messageRef,
          reason: 'duplicate_message_ref',
        };
      }

      try {
        const sendRes = await this.deps.gateway.send({
          messageRef,
          recipientPhone: phone,
          body: bodyText,
          deviceKode,
        });

        if (sendRes.ok) {
          if (deviceId) {
            await dao.incrementDeviceDailyUsed(deviceId);
          }
          await dao.markMessageSent(log.id, sendRes.providerMessageId, { ok: true });
          this.deps.logger.info({
            msg: 'whatsapp_message_sent',
            message_ref: messageRef,
            recipient: phone,
            event_key: eventKey,
          });
          return { status: 'sent', messageRef, recipientPhone: phone };
        } else {
          await dao.markMessageFailed(log.id, sendRes.error ?? 'Send failed', { ok: false });
          return { status: 'failed', messageRef, recipientPhone: phone, reason: sendRes.error };
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await dao.markMessageFailed(log.id, errorMsg, { exception: errorMsg });
        return { status: 'failed', messageRef, recipientPhone: phone, reason: errorMsg };
      }
    });
  }
}