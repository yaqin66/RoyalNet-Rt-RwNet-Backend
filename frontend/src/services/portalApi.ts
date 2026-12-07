import { api } from './api';
import type { ApiResponse, PortalInvoice, PortalSummary } from '../types';

export const portalApi = {
  login: (payload: { pppoeUsername: string; phoneNumber: string }) =>
    api.post<
      ApiResponse<{
        token: string;
        customer: {
          id: string;
          name: string;
          pppoeUsername: string;
          status: string;
          packageName: string;
        };
      }>
    >('/auth/portal/login', payload),
  summary: () => api.get<ApiResponse<PortalSummary>>('/portal/summary'),
  invoices: () => api.get<ApiResponse<PortalInvoice[]>>('/portal/invoices'),
  createPayment: () =>
    api.post<
      ApiResponse<{ snapToken: string; redirectUrl?: string; invoiceNumber: string; amount: number }>
    >('/portal/pay'),
};
