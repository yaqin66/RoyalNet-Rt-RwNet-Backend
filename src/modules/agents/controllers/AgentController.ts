import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { AgentWalletService } from '../services/AgentWalletService.js';

export class AgentController {
  constructor(private readonly service: AgentWalletService) {}

  listAgents = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.listAgents();
    reply.code(200).send(res);
  };

  createAgent = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      namaUsaha?: string;
      namaPemilik?: string;
      phone?: string;
      alamat?: string;
      agentType?: string;
      komisiOnetimeIdr?: string | number;
      komisiRecurringIdr?: string | number;
    };

    if (!body.namaUsaha || !body.namaPemilik || !body.phone) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field namaUsaha, namaPemilik, dan phone wajib diisi',
      );
    }

    const created = await this.service.createAgent({
      namaUsaha: body.namaUsaha,
      namaPemilik: body.namaPemilik,
      phone: body.phone,
      alamat: body.alamat,
      agentType: body.agentType,
      komisiOnetimeIdr:
        body.komisiOnetimeIdr !== undefined && String(body.komisiOnetimeIdr).trim() !== ''
          ? BigInt(String(body.komisiOnetimeIdr))
          : 5000n,
      komisiRecurringIdr:
        body.komisiRecurringIdr !== undefined && String(body.komisiRecurringIdr).trim() !== ''
          ? BigInt(String(body.komisiRecurringIdr))
          : 0n,
    });

    reply.code(201).send({ data: created });
  };

  updateAgent = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID agen tidak valid');
    }

    const body = (request.body ?? {}) as {
      namaUsaha?: string;
      namaPemilik?: string;
      phone?: string;
      alamat?: string;
      komisiOnetimeIdr?: string | number;
      komisiRecurringIdr?: string | number;
      status?: string;
    };

    if (!body.namaUsaha || !body.namaPemilik || !body.phone) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field namaUsaha, namaPemilik, dan phone wajib diisi',
      );
    }

    const updated = await this.service.updateAgent(BigInt(params.id), {
      namaUsaha: body.namaUsaha,
      namaPemilik: body.namaPemilik,
      phone: body.phone,
      alamat: body.alamat,
      komisiOnetimeIdr:
        body.komisiOnetimeIdr !== undefined && String(body.komisiOnetimeIdr).trim() !== ''
          ? BigInt(String(body.komisiOnetimeIdr))
          : 5000n,
      komisiRecurringIdr:
        body.komisiRecurringIdr !== undefined && String(body.komisiRecurringIdr).trim() !== ''
          ? BigInt(String(body.komisiRecurringIdr))
          : undefined,
      status: body.status,
    });

    reply.code(200).send({ data: updated });
  };

  deleteAgent = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID agen tidak valid');
    }

    const res = await this.service.deleteAgent(BigInt(params.id));
    reply.code(200).send({ data: res });
  };

  resetAgentPassword = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID agen tidak valid');
    }

    const res = await this.service.resetAgentPassword(BigInt(params.id));
    reply.code(200).send({ data: res });
  };

  portalLogin = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as { kodeAgen?: string; password?: string };
    if (!body.kodeAgen || !body.password) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Kode Agen dan password wajib diisi');
    }
    const res = await this.service.loginAgentPortal(body.kodeAgen, body.password);
    reply.code(200).send(res);
  };

  portalMe = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const agentPublicId = (request as FastifyRequest & { agentPublicId?: string }).agentPublicId;
    if (!agentPublicId) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi agen tidak valid');
    }
    const res = await this.service.getAgentPortalOverview(agentPublicId);
    reply.code(200).send({ data: res });
  };

  portalWithdraw = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const agentPublicId = (request as FastifyRequest & { agentPublicId?: string }).agentPublicId;
    if (!agentPublicId) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi agen tidak valid');
    }
    const body = (request.body ?? {}) as {
      amountIdr?: string | number;
      bankName?: string;
      bankAccountNumber?: string;
      bankAccountName?: string;
    };
    if (!body.amountIdr || !body.bankName || !body.bankAccountNumber || !body.bankAccountName) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nominal, nama bank, nomor rekening, dan nama pemilik rekening wajib diisi',
      );
    }

    const overview = await this.service.getAgentPortalOverview(agentPublicId);
    const wd = await this.service.requestWithdrawal({
      agentId: BigInt(overview.profile.agentId),
      amountIdr: BigInt(String(body.amountIdr)),
      adminFeeIdr: 0n,
      bankName: body.bankName,
      bankAccountNumber: body.bankAccountNumber,
      bankAccountName: body.bankAccountName,
    });
    reply.code(201).send({ data: wd });
  };

  getWallet = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID agen tidak valid');
    }
    const res = await this.service.getWalletDetails(BigInt(params.id));
    reply.code(200).send({
      data: {
        wallet: {
          id: res.wallet.id.toString(),
          agentId: res.wallet.agent_id.toString(),
          availableBalanceIdr: res.wallet.available_balance_idr.toString(),
          heldBalanceIdr: res.wallet.held_balance_idr.toString(),
          withdrawnTotalIdr: res.wallet.withdrawn_total_idr.toString(),
          lifetimeEarnedIdr: res.wallet.lifetime_earned_idr.toString(),
          currencyCode: res.wallet.currency_code,
          isActive: res.wallet.is_active,
          lastActivityAt: res.wallet.last_activity_at,
        },
        transactions: res.transactions,
      },
    });
  };

  releaseCommissions = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID agen tidak valid');
    }
    const res = await this.service.releaseMatureCommissions(BigInt(params.id));
    reply.code(200).send({ data: res });
  };

  requestWithdrawal = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as {
      amountIdr?: string | number;
      adminFeeIdr?: string | number;
      bankName?: string;
      bankAccountNumber?: string;
      bankAccountName?: string;
    };

    if (
      !params.id ||
      !/^\d+$/.test(params.id) ||
      !body.amountIdr ||
      !body.bankName ||
      !body.bankAccountNumber ||
      !body.bankAccountName
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field amountIdr, bankName, bankAccountNumber, dan bankAccountName wajib diisi',
      );
    }

    const res = await this.service.requestWithdrawal({
      agentId: BigInt(params.id),
      amountIdr: BigInt(String(body.amountIdr)),
      adminFeeIdr: body.adminFeeIdr ? BigInt(String(body.adminFeeIdr)) : 0n,
      bankName: body.bankName,
      bankAccountNumber: body.bankAccountNumber,
      bankAccountName: body.bankAccountName,
    });

    reply.code(201).send({ data: res });
  };

  approveWithdrawal = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as { transferRef?: string };
    if (!params.id || !/^\d+$/.test(params.id) || !body.transferRef) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'ID penarikan dan transferRef wajib disertakan',
      );
    }
    const res = await this.service.approveWithdrawal(BigInt(params.id), body.transferRef);
    reply.code(200).send({ data: res });
  };

  rejectWithdrawal = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as { reason?: string };
    if (!params.id || !/^\d+$/.test(params.id) || !body.reason) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'ID penarikan dan alasan penolakan (reason) wajib disertakan',
      );
    }
    const res = await this.service.rejectWithdrawal(BigInt(params.id), body.reason);
    reply.code(200).send({ data: res });
  };

  auditWallet = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID wallet tidak valid');
    }
    const res = await this.service.auditWalletBalanceVsLedger(BigInt(params.id));
    reply.code(200).send({ data: res });
  };
}