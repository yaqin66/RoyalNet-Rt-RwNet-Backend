// src/modules/whatsapp/controllers/WhatsAppGatewayController.ts
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { WhatsAppGatewayService, WaGatewayConfig } from '../services/WhatsAppGatewayServices.js';

export class WhatsAppGatewayController {
  constructor(private readonly service: WhatsAppGatewayService) {}

  getConfig = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const config = await this.service.getConfig();
    reply.code(200).send({ data: config });
  };

  saveConfig = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as Partial<WaGatewayConfig>;
    const updated = await this.service.updateConfig(body);
    reply.code(200).send({ data: updated });
  };

  listLogs = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const logs = await this.service.listLogs(60);
    reply.code(200).send({ data: logs });
  };

  sendTest = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as { phone?: string; message?: string };
    if (!body.phone || !body.message) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nomor tujuan dan pesan tes wajib diisi');
    }
    const result = await this.service.dispatchMessage({
      eventType: 'manual_test',
      phone: body.phone,
      recipientName: 'Test Admin RoyalNet',
      message: body.message,
      forceSend: true,
    });
    reply.code(200).send({ data: result });
  };

  triggerRemindersNow = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const summary = await this.service.runScheduledReminders();
    reply.code(200).send({ data: summary });
  };
}