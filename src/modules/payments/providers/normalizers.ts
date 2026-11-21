/**
 * Payment Provider Normalizers & Signature Verifiers
 * ---------------------------------------------------------------------------
 * Mendukung Midtrans, Moota, Cekmutasi -> NormalizedPayment standar RoyalNet.
 */
import { createHash } from 'node:crypto';
import type { NormalizedPayment } from '../services/PaymentWebhookService.js';

export interface MidtransPayload {
  order_id: string;
  transaction_id: string;
  transaction_status: string;
  fraud_status?: string;
  status_code: string;
  gross_amount: string;
  signature_key: string;
  payment_type: string;
  settlement_time?: string;
  va_numbers?: Array<{ bank: string; va_number: string }>;
  permata_va_number?: string;
  [key: string]: unknown;
}

export interface MootaWebhookPayload {
  data?: MootaEntry[];
  [key: string]: unknown;
}


export interface MootaEntry {
  bank_type?: string;
  date?: string;
  amount?: number | string;
  description?: string;
  type?: 'CR' | 'DB';
  mutation_id?: string | number;
  transaction_id?: string | number;
  token?: string;
  [key: string]: unknown;
}

export interface CekmutasiPayload {
  action: string;
  data: {
    id: number | string;
    service_name?: string;
    type?: 'credit' | 'debit';
    amount?: number | string;
    description?: string;
    created_at?: string;
    [key: string]: unknown;
  };
}

export function verifyMidtransSignature(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  serverKey: string,
  signatureKey: string,
): boolean {
  if (!orderId || !statusCode || !grossAmount || !serverKey || !signatureKey) return false;
  const payload = `${orderId}${statusCode}${grossAmount}${serverKey}`;
  const computed = createHash('sha512').update(payload).digest('hex');
  return computed.toLowerCase() === signatureKey.toLowerCase();
}

export function normalizeMidtrans(
  payload: MidtransPayload,
  serverKey: string,
): NormalizedPayment | null {
  const isSettled =
    payload.transaction_status === 'settlement' ||
    (payload.transaction_status === 'capture' && payload.fraud_status === 'accept');

  if (!isSettled) return null;

  const signatureValid = verifyMidtransSignature(
    payload.order_id,
    payload.status_code,
    payload.gross_amount,
    serverKey,
    payload.signature_key,
  );

  const parsedAmount = Math.round(Number(payload.gross_amount));
  const bank = payload.va_numbers?.[0]?.bank ?? (payload.permata_va_number ? 'permata' : payload.payment_type);

  return {
    provider: 'midtrans',
    providerTransactionId: payload.transaction_id,
    senderBankRef: null,
    channelCode: payload.payment_type,
    amountIdr: BigInt(parsedAmount),
    adminFeeIdr: 0n,
    uniqueCode: null,
    senderBank: bank,
    senderName: null,
    invoiceNumberHint: payload.order_id,
    rawPayloadJson: payload as unknown as Record<string, unknown>,
    signatureValid,
    receivedAt: payload.settlement_time ? new Date(payload.settlement_time) : new Date(),
  };
}

export function normalizeMoota(
  entry: MootaEntry,
  expectedToken: string,
  tokenHeader?: string,
): NormalizedPayment | null {
  if (entry.type && entry.type !== 'CR') return null;

  const signatureValid = Boolean(
    (tokenHeader && tokenHeader === expectedToken) ||
    (entry.token && entry.token === expectedToken)
  );

  const amountNumber = Math.round(Number(entry.amount));
  if (isNaN(amountNumber) || amountNumber <= 0) return null;

  const amountBig = BigInt(amountNumber);
  const txnId = String(entry.mutation_id || entry.transaction_id || `moota-${Date.now()}`);
  const last3 = Number(amountBig % 1000n);
  const uniqueCode = last3 >= 100 && last3 <= 999 ? last3 : null;

  return {
    provider: 'moota',
    providerTransactionId: txnId,
    senderBankRef: txnId,
    channelCode: entry.bank_type || 'bank_transfer',
    amountIdr: amountBig,
    adminFeeIdr: 0n,
    uniqueCode,
    senderBank: entry.bank_type || 'BANK',
    senderName: null,
    invoiceNumberHint: extractInvoiceNumber(entry.description || ''),
    rawPayloadJson: entry as unknown as Record<string, unknown>,
    signatureValid,
    receivedAt: entry.date ? new Date(entry.date) : new Date(),
  };
}

export function normalizeCekmutasi(
  payload: CekmutasiPayload,
  apiSignatureReceived: string,
  apiSignatureExpected: string,
): NormalizedPayment | null {
  if (payload.action !== 'payment_report' || payload.data.type !== 'credit') return null;

  const signatureValid = Boolean(
    apiSignatureReceived &&
    apiSignatureExpected &&
    apiSignatureReceived.toLowerCase() === apiSignatureExpected.toLowerCase(),
  );

  const amountNumber = Math.round(Number(payload.data.amount));
  if (isNaN(amountNumber) || amountNumber <= 0) return null;

  const amountBig = BigInt(amountNumber);
  const txnId = String(payload.data.id);
  const last3 = Number(amountBig % 1000n);
  const uniqueCode = last3 >= 100 && last3 <= 999 ? last3 : null;

  return {
    provider: 'cekmutasi',
    providerTransactionId: txnId,
    senderBankRef: txnId,
    channelCode: payload.data.service_name || 'bank_transfer',
    amountIdr: amountBig,
    adminFeeIdr: 0n,
    uniqueCode,
    senderBank: payload.data.service_name || 'BANK',
    senderName: null,
    invoiceNumberHint: extractInvoiceNumber(payload.data.description || ''),
    rawPayloadJson: payload as unknown as Record<string, unknown>,
    signatureValid,
    receivedAt: payload.data.created_at ? new Date(payload.data.created_at) : new Date(),
  };
}

function extractInvoiceNumber(desc: string): string | null {
  const match = desc.match(/INV-[A-Z0-9-]{6,28}/i);
  return match ? match[0].toUpperCase() : null;
}
