// src/modules/finance/controllers/FinanceReportController.ts
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type {
  ExpenseCategory,
  FinanceReportService,
} from '../services/FinanceReportService.js';

export class FinanceReportController {
  constructor(private readonly service: FinanceReportService) {}

  getProfitLoss = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = (request.query ?? {}) as { month?: string };
    const report = await this.service.getMonthlyProfitLoss(query.month);
    reply.code(200).send({ data: report });
  };

  listExpenses = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = (request.query ?? {}) as { month?: string };
    const items = await this.service.listExpenses(query.month);
    reply.code(200).send({ data: items });
  };

  createExpense = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      expenseDate?: string;
      category?: ExpenseCategory;
      title?: string;
      vendorName?: string;
      amount?: number;
      paymentMethod?: string;
      notes?: string;
    };
    if (!body.expenseDate || !body.category || !body.title || body.amount === undefined) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Tanggal, kategori, judul pengeluaran, dan nominal wajib diisi',
      );
    }
    const created = await this.service.createExpense({
      expenseDate: body.expenseDate,
      category: body.category,
      title: body.title,
      vendorName: body.vendorName ?? null,
      amount: Number(body.amount),
      paymentMethod: body.paymentMethod ?? 'transfer',
      notes: body.notes ?? null,
      createdBy: request.authUser?.publicId ?? null,
    });
    reply.code(201).send({ data: created });
  };

  updateExpense = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as {
      expenseDate?: string;
      category?: ExpenseCategory;
      title?: string;
      vendorName?: string;
      amount?: number;
      paymentMethod?: string;
      notes?: string;
    };
    if (!params.id || !body.expenseDate || !body.category || !body.title || body.amount === undefined) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'ID, tanggal, kategori, judul, dan nominal wajib diisi',
      );
    }
    const updated = await this.service.updateExpense(params.id, {
      expenseDate: body.expenseDate,
      category: body.category,
      title: body.title,
      vendorName: body.vendorName ?? null,
      amount: Number(body.amount),
      paymentMethod: body.paymentMethod,
      notes: body.notes ?? null,
    });
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Data pengeluaran tidak ditemukan');
    }
    reply.code(200).send({ data: updated });
  };

  deleteExpense = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'ID pengeluaran wajib diisi');
    }
    await this.service.deleteExpense(params.id);
    reply.code(200).send({ data: { success: true } });
  };
}