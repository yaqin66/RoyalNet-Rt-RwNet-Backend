import type { Logger } from '../../core/logger.js';
import type { WhatsappGateway } from './FakeWhatsappGateway.js';

export interface GowaGatewayConfig {
  readonly baseUrl: string;
  readonly basicAuthUser?: string | undefined;
  readonly basicAuthPass?: string | undefined;
  readonly logger: Logger;
}

type SendInput = Parameters<WhatsappGateway['send']>[0];
type SendResult = Awaited<ReturnType<WhatsappGateway['send']>>;

export class GowaWhatsappGateway implements WhatsappGateway {
  constructor(private readonly config: GowaGatewayConfig) {}

  private normalizeJid(rawPhone: string): string {
    let digits = rawPhone.replace(/\D/g, '');
    if (digits.startsWith('0')) {
      digits = `62${digits.slice(1)}`;
    } else if (digits.startsWith('8')) {
      digits = `62${digits}`;
    }
    return `${digits}@s.whatsapp.net`;
  }

  async send(input: SendInput): Promise<SendResult> {
    const jid = this.normalizeJid(input.recipientPhone);
    const url = `${this.config.baseUrl.replace(/\/+$/, '')}/send/message`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.config.basicAuthUser && this.config.basicAuthPass) {
      const token = Buffer.from(
        `${this.config.basicAuthUser}:${this.config.basicAuthPass}`,
      ).toString('base64');
      headers['Authorization'] = `Basic ${token}`;
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          phone: jid,
          message: input.body,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
        results?: { message_id?: string };
      };

      if (!res.ok) {
        const errMsg = data.message || `HTTP ${res.status} dari GOWA`;
        this.config.logger.error({
          msg: 'gowa_send_failed',
          message_ref: input.messageRef,
          recipient: jid,
          error: errMsg,
        });
        return { ok: false, providerMessageId: null, error: errMsg } as unknown as SendResult;
      }

      return {
        ok: true,
        providerMessageId: data.results?.message_id ?? input.messageRef,
      } as SendResult;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.config.logger.error({
        msg: 'gowa_network_error',
        message_ref: input.messageRef,
        recipient: jid,
        error: errMsg,
      });
      return { ok: false, providerMessageId: null, error: errMsg } as unknown as SendResult;
    }
  }
}