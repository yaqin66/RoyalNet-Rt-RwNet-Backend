/**
 * FakeWhatsappGateway (Fase 10 — Mock WhatsApp Gateway)
 * ---------------------------------------------------------------------------
 * Mendukung simulasi pengiriman pesan WhatsApp (Baileys / Wablas)
 * tanpa memerlukan nomor WA aktif di lingkungan pengujian.
 */

export interface SentWhatsappMessage {
  readonly messageRef: string;
  readonly recipientPhone: string;
  readonly body: string;
  readonly deviceKode: string;
  readonly providerMessageId: string;
  readonly sentAt: Date;
}

export interface WhatsappSendResult {
  readonly ok: boolean;
  readonly providerMessageId: string;
  readonly error?: string | undefined;
}

export interface WhatsappGateway {
  send(input: {
    messageRef: string;
    recipientPhone: string;
    body: string;
    deviceKode: string;
  }): Promise<WhatsappSendResult>;
}

export class FakeWhatsappGateway implements WhatsappGateway {
  private readonly sentMessages: SentWhatsappMessage[] = [];
  private shouldFail = false;
  private failureReason = 'Gateway offline';

  setFailure(shouldFail: boolean, reason = 'Gateway offline'): void {
    this.shouldFail = shouldFail;
    this.failureReason = reason;
  }

  async send(input: {
    messageRef: string;
    recipientPhone: string;
    body: string;
    deviceKode: string;
  }): Promise<WhatsappSendResult> {
    if (this.shouldFail) {
      return {
        ok: false,
        providerMessageId: `ERR-${Date.now()}`,
        error: this.failureReason,
      };
    }

    const providerMessageId = `WAMID-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    this.sentMessages.push({
      messageRef: input.messageRef,
      recipientPhone: input.recipientPhone,
      body: input.body,
      deviceKode: input.deviceKode,
      providerMessageId,
      sentAt: new Date(),
    });

    return {
      ok: true,
      providerMessageId,
    };
  }

  getSentMessages(): readonly SentWhatsappMessage[] {
    return this.sentMessages;
  }

  clear(): void {
    this.sentMessages.length = 0;
  }
}
