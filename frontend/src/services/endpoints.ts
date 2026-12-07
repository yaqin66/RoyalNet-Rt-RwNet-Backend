import { api } from './api';
import type {
  AdminRole,
  AdminUser,
  ApiResponse,
  ActivityLog,
  Customer,
  DashboardStats,
  FiberMap,
  FiberOdp,
  FiberOdpInput,
  FiberRoute,
  FiberRouteInput,
  MikrotikJobRecord,
  MikrotikRouter,
  NetworkMap,
  Package,
  PppProfileBundle,
  Transaction,
} from '../types';

/**
 * Query params accepted by the list endpoints. Each menu endpoint validates and
 * paginates on the server, so these can also be exercised directly in a browser.
 */

// GET /api/admins
export interface AdminListParams {
  role?: AdminRole;
  isActive?: boolean;
  search?: string;
  limit?: number;
  page?: number;
}

// GET /api/jobs
export interface JobListParams {
  status?: 'QUEUED' | 'PROCESSING' | 'DONE' | 'FAILED';
  /** Mirrors `MikrotikJobType` in prisma/schema.prisma. */
  jobType?:
    | 'CREATE_SECRET'
    | 'UPDATE_PROFILE'
    | 'DISCONNECT_SESSION'
    | 'SET_PROFILE_AND_DISCONNECT'
    | 'SYNC_PROFILE'
    | 'DELETE_PROFILE';
  customerId?: string;
  routerId?: string;
  limit?: number;
  page?: number;
}

// GET /api/activity
export interface ActivityListParams {
  action?: string;
  entity?: string;
  actor?: string;
  search?: string;
  /** ISO date / YYYY-MM-DD */
  from?: string;
  /** ISO date / YYYY-MM-DD (inclusive) */
  to?: string;
  limit?: number;
  page?: number;
}

// ---------------- Auth ----------------
export const authApi = {
  login: (payload: { email: string; password: string }) =>
    api.post<ApiResponse<{ token: string; user: AdminUser }>>('/auth/login', payload),
  me: () => api.get<ApiResponse<AdminUser>>('/auth/me'),
};

// ---------------- Admins (menu "Manajemen Admin") ----------------
export interface AdminApiInput {
  name: string;
  email: string;
  password: string;
  role: AdminRole;
}

export const adminApi = {
  list: (params?: AdminListParams) => api.get<ApiResponse<AdminUser[]>>('/admins', { params }),
  create: (payload: AdminApiInput) => api.post<ApiResponse<AdminUser>>('/admins', payload),
};

// ---------------- Dashboard (menu "Dashboard") ----------------
export const dashboardApi = {
  stats: () => api.get<ApiResponse<DashboardStats>>('/dashboard/stats'),
  networkMap: () => api.get<ApiResponse<NetworkMap>>('/dashboard/network-map'),
};

// ---------------- Fiber map (menu "Peta Jaringan") ----------------
export const fiberMapApi = {
  get: () => api.get<ApiResponse<FiberMap>>('/fiber-map'),
};

// ---------------- Jobs (menu "Antrean Router") ----------------
export const jobApi = {
  list: (params?: JobListParams) =>
    api.get<ApiResponse<MikrotikJobRecord[]>>('/jobs', { params }),
};

// ---------------- Activity (menu "Log Aktivitas") ----------------
export const activityApi = {
  list: (params?: ActivityListParams) =>
    api.get<ApiResponse<ActivityLog[]>>('/activity', { params }),
};

// ---------------- Fiber routes (manually drawn FO cables) ----------------
export const fiberRouteApi = {
  list: () => api.get<ApiResponse<FiberRoute[]>>('/fiber-routes'),
  create: (payload: FiberRouteInput) => api.post<ApiResponse<FiberRoute>>('/fiber-routes', payload),
  update: (id: string, payload: Partial<FiberRouteInput>) =>
    api.put<ApiResponse<FiberRoute>>(`/fiber-routes/${id}`, payload),
  remove: (id: string) => api.delete<ApiResponse<never>>(`/fiber-routes/${id}`),
};

// ---------------- Fiber ODPs (manually placed distribution points) ----------------
export const fiberOdpApi = {
  list: () => api.get<ApiResponse<FiberOdp[]>>('/fiber-odps'),
  create: (payload: FiberOdpInput) => api.post<ApiResponse<FiberOdp>>('/fiber-odps', payload),
  update: (id: string, payload: Partial<FiberOdpInput>) =>
    api.put<ApiResponse<FiberOdp>>(`/fiber-odps/${id}`, payload),
  remove: (id: string) => api.delete<ApiResponse<never>>(`/fiber-odps/${id}`),
};

// ---------------- Packages ----------------
export const packageApi = {
  list: (includeInactive = false) =>
    api.get<ApiResponse<Package[]>>('/packages', { params: { includeInactive } }),
  create: (payload: Partial<Package>) => api.post<ApiResponse<Package>>('/packages', payload),
  update: (id: string, payload: Partial<Package>) =>
    api.put<ApiResponse<Package>>(`/packages/${id}`, payload),
  remove: (id: string) => api.delete<ApiResponse<never>>(`/packages/${id}`),
  /**
   * PPP > Profiles as they exist on the router (single source of truth for the
   * profile-name dropdown).
   */
  pppProfiles: (routerId?: string) =>
    api.get<ApiResponse<PppProfileBundle>>('/packages/ppp-profiles', {
      params: routerId ? { routerId } : undefined,
    }),
  /** Queue one package → router reconciliation job. */
  sync: (id: string) =>
    api.post<ApiResponse<{ packageId: string; profile: string; rateLimit: string }>>(
      `/packages/${id}/sync`,
    ),
  /** Re-apply every active package (idempotent). */
  syncAll: () =>
    api.post<ApiResponse<{ routerId: string; queued: string[]; skipped: Array<{ name: string; reason: string }> }>>(
      '/packages/sync',
    ),
};

// ---------------- Routers ----------------
export const routerApi = {
  list: () => api.get<ApiResponse<MikrotikRouter[]>>('/routers'),
  create: (payload: Record<string, unknown>) =>
    api.post<ApiResponse<MikrotikRouter>>('/routers', payload),
  update: (id: string, payload: Record<string, unknown>) =>
    api.put<ApiResponse<MikrotikRouter>>(`/routers/${id}`, payload),
  remove: (id: string) => api.delete<ApiResponse<never>>(`/routers/${id}`),
  ping: (id: string) =>
    api.get<ApiResponse<{ online: boolean; identity?: string; error?: string }>>(`/routers/${id}/ping`),
};

// ---------------- Customers ----------------
export interface CustomerListParams {
  status?: string;
  packageId?: string;
  search?: string;
}

export const customerApi = {
  list: (params: CustomerListParams = {}) =>
    api.get<ApiResponse<Customer[]>>('/customers', { params }),
  get: (id: string) => api.get<ApiResponse<Customer>>(`/customers/${id}`),
  create: (payload: Record<string, unknown>) =>
    api.post<ApiResponse<Customer>>('/customers', payload),
  update: (id: string, payload: Record<string, unknown>) =>
    api.put<ApiResponse<Customer>>(`/customers/${id}`, payload),
  remove: (id: string) => api.delete<ApiResponse<never>>(`/customers/${id}`),
  isolate: (id: string) => api.post<ApiResponse<never>>(`/customers/${id}/isolate`),
  activate: (id: string) => api.post<ApiResponse<never>>(`/customers/${id}/activate`),
};

// ---------------- Invoices (menu "Tagihan & Pembayaran") ----------------
// The UI speaks "invoice" while the controller/DB speak "transaction"; the
// menu endpoint is /api/invoices (/api/transactions remains a deprecated alias).
export interface TransactionListParams {
  status?: string;
  periodMonth?: number;
  periodYear?: number;
  customerId?: string;
  search?: string;
}

export const transactionApi = {
  list: (params: TransactionListParams = {}) =>
    api.get<ApiResponse<Transaction[]>>('/invoices', { params }),
  get: (id: string) => api.get<ApiResponse<Transaction>>(`/invoices/${id}`),
  generate: (payload: {
    periodMonth: number;
    periodYear: number;
    onlyActive?: boolean;
    customerIds?: string[];
  }) => api.post<ApiResponse<{ created: string[]; skipped: string[] }>>('/invoices/generate', payload),
  runAutoBilling: (payload: { periodMonth?: number; periodYear?: number } = {}) =>
    api.post<ApiResponse<{ created: string[]; skipped: string[]; total: number; period: string }>>(
      '/invoices/generate-auto',
      payload,
    ),
  manualPayment: (id: string, paymentMethod: string) =>
    api.post<ApiResponse<Transaction>>(`/invoices/${id}/manual-payment`, { paymentMethod }),
  remove: (id: string) => api.delete<ApiResponse<never>>(`/invoices/${id}`),
};
