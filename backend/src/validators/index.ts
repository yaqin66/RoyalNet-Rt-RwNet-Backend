import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email('Email tidak valid'),
  password: z.string().min(6, 'Password minimal 6 karakter'),
});

export const clientLoginSchema = z.object({
  pppoeUsername: z.string().min(1, 'Username PPPoE wajib diisi'),
  phoneNumber: z.string().min(6, 'Nomor telepon wajib diisi'),
});

export const createAdminSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(6),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'TECHNICIAN']).default('ADMIN'),
});

export const routerSchema = z.object({
  name: z.string().min(2, 'Nama router wajib diisi'),
  ipAddress: z.string().min(3, 'IP address wajib diisi'),
  apiUsername: z.string().min(1, 'Username API wajib diisi'),
  apiPassword: z.string().min(1, 'Password API wajib diisi'),
  apiPort: z.coerce.number().int().min(1).max(65535).default(8728),
  isActive: z.boolean().default(true),
});

export const routerUpdateSchema = routerSchema.partial().extend({
  apiPassword: z.string().min(1).optional(),
});

/**
 * RouterOS rate-limit as typed by an admin: `20M/20M`, `10M/2M`, `512k`,
 * or a bare number (interpreted as Mbps by `toRateLimit`). Validating the shape
 * here stops a typo from becoming a FAILED job after the package was saved.
 */
const rateLimitField = z
  .string()
  .trim()
  .regex(
    /^\d+(\.\d+)?[kKmMgG]?(\/\d+(\.\d+)?[kKmMgG]?)?$/,
    'Format kecepatan harus seperti 20M/20M, 10M/2M, atau 512k',
  );

/** Optional PPP gateway subnet, e.g. "10.10.20.1/24". */
const ipv4CidrField = z
  .string()
  .trim()
  .regex(/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/, 'Format subnet harus seperti 10.10.20.1/24');

export const packageSchema = z.object({
  name: z.string().min(2, 'Nama paket wajib diisi'),
  mikrotikProfileName: z
    .string()
    .trim()
    .min(1, 'Nama profil MikroTik wajib diisi')
    // RouterOS profile names cannot contain spaces' surrounding whitespace and
    // are compared verbatim when a secret is created.
    .max(64, 'Nama profil maksimal 64 karakter')
    .regex(/^[^"']+$/, 'Nama profil tidak boleh mengandung tanda kutip'),
  price: z.coerce.number().positive('Harga harus lebih dari 0'),
  speedLimit: rateLimitField,
  pppLocalAddress: ipv4CidrField.optional().nullable().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const packageUpdateSchema = packageSchema.partial();

export const customerSchema = z.object({
  name: z.string().min(2, 'Nama wajib diisi'),
  packageId: z.string().uuid('Package tidak valid'),
  routerId: z.string().uuid().optional().nullable(),
  phoneNumber: z.string().min(6, 'Nomor telepon wajib diisi'),
  address: z.string().min(3, 'Alamat wajib diisi'),
  odpName: z.string().min(1, 'Nama ODP wajib diisi'),
  odpPort: z.coerce.number().int().min(1, 'Port ODP minimal 1'),
  odpId: z.string().uuid('ODP tidak valid').optional().nullable(),
  opticalPower: z.string().min(1, 'Redaman optik wajib diisi'),
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  pppoeUsername: z
    .string()
    .min(3, 'Username PPPoE minimal 3 karakter')
    .regex(/^[a-zA-Z0-9._@-]+$/, 'Username PPPoE hanya boleh huruf, angka, . _ @ -'),
  pppoePassword: z.string().min(4, 'Password PPPoE minimal 4 karakter'),
  status: z.enum(['ACTIVE', 'ISOLATED', 'INACTIVE']).default('ACTIVE'),
  dueDate: z.coerce.number().int().min(1).max(28, 'Tanggal jatuh tempo 1-28').default(10),
});

export const customerUpdateSchema = customerSchema.partial();

export const transactionSchema = z.object({
  customerId: z.string().uuid(),
  periodMonth: z.coerce.number().int().min(1).max(12),
  periodYear: z.coerce.number().int().min(2020).max(2100),
  amount: z.coerce.number().positive().optional(),
});

export const generateInvoicesSchema = z.object({
  periodMonth: z.coerce.number().int().min(1).max(12),
  periodYear: z.coerce.number().int().min(2020).max(2100),
  customerIds: z.array(z.string().uuid()).optional(),
  onlyActive: z.boolean().default(true),
});

export const manualPaymentSchema = z.object({
  paymentMethod: z.string().min(2, 'Metode pembayaran wajib diisi'),
});

/** A single [lat, lng] waypoint of a drawn fiber-optic route. */
const waypointSchema = z.tuple([
  z.coerce.number().min(-90, 'Latitude tidak valid').max(90, 'Latitude tidak valid'),
  z.coerce.number().min(-180, 'Longitude tidak valid').max(180, 'Longitude tidak valid'),
]);

export const fiberRouteSchema = z.object({
  name: z.string().min(1, 'Nama jalur wajib diisi'),
  sourceType: z.enum(['OLT', 'ODP', 'CLIENT']),
  sourceId: z.string().min(1, 'Node asal wajib diisi'),
  targetType: z.enum(['ODP', 'CLIENT', 'CUSTOM']).default('CUSTOM'),
  targetId: z.string().min(1).optional().nullable(),
  cableType: z.string().min(1).default('G.652D'),
  coreCount: z.coerce.number().int().min(1).max(288).optional().nullable(),
  lengthMeter: z.coerce.number().min(0).optional().nullable(),
  waypoints: z.array(waypointSchema).min(2, 'Minimal 2 titik untuk membentuk jalur'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Warna harus format hex #RRGGBB')
    .optional()
    .nullable(),
  notes: z.string().optional().nullable(),
});

export const fiberRouteUpdateSchema = fiberRouteSchema.partial();

/** A manually placed Optical Distribution Point on the fiber map. */
export const fiberOdpSchema = z.object({
  name: z.string().min(1, 'Nama ODP wajib diisi'),
  lat: z.coerce.number().min(-90, 'Latitude tidak valid').max(90, 'Latitude tidak valid'),
  lng: z.coerce.number().min(-180, 'Longitude tidak valid').max(180, 'Longitude tidak valid'),
  capacity: z.coerce.number().int().min(1).max(288).optional().nullable(),
  notes: z.string().optional().nullable(),
});

export const fiberOdpUpdateSchema = fiberOdpSchema.partial();

// ------------------------------------------------------------------
// Shared list/pagination query params
// ------------------------------------------------------------------

/** 1-based page number, defaults to 1. */
const pageField = z.coerce.number().int().min(1, 'Halaman minimal 1').default(1);

/** Page size. Each resource picks its own default/max via `limitField`. */
const limitField = (def: number, max: number) =>
  z.coerce
    .number()
    .int()
    .min(1, 'Limit minimal 1')
    .max(max, `Limit maksimal ${max}`)
    .default(def);

/** ISO date or `YYYY-MM-DD` accepted for range filters. */
const dateField = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Format tanggal tidak valid');

/**
 * GET /api/jobs
 * Example: /api/jobs?status=QUEUED&jobType=CREATE_SECRET&limit=20&page=1
 */
export const jobListQuerySchema = z.object({
  status: z.enum(['QUEUED', 'PROCESSING', 'DONE', 'FAILED']).optional(),
  jobType: z
    .enum([
      'CREATE_SECRET',
      'UPDATE_PROFILE',
      'DISCONNECT_SESSION',
      'SET_PROFILE_AND_DISCONNECT',
      'SYNC_PROFILE',
      'DELETE_PROFILE',
    ])
    .optional(),
  customerId: z.string().uuid('Customer tidak valid').optional(),
  routerId: z.string().uuid('Router tidak valid').optional(),
  limit: limitField(50, 200),
  page: pageField,
});

/**
 * GET /api/activity
 * Example: /api/activity?action=DELETE_CUSTOMER&entity=Customer&limit=20
 */
export const activityListQuerySchema = z.object({
  action: z.string().trim().min(1).optional(),
  entity: z.string().trim().min(1).optional(),
  actor: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
  from: dateField.optional(),
  to: dateField.optional(),
  limit: limitField(30, 200),
  page: pageField,
});

/**
 * GET /api/admins
 * Example: /api/admins?role=SUPER_ADMIN&isActive=true
 */
export const adminListQuerySchema = z.object({
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'TECHNICIAN']).optional(),
  isActive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  search: z.string().trim().min(1).optional(),
  limit: limitField(100, 200),
  page: pageField,
});

/**
 * Optional flags shared by customer mutations.
 * `syncRouter=false` keeps the mutation DB-only so that testing the Pelanggan
 * menu does not enqueue MikroTik jobs (which would pollute the Jobs menu).
 */
export const customerMutationQuerySchema = z.object({
  syncRouter: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? true : v === 'true')),
});

/**
 * DELETE /api/customers/:id
 * `soft` (default) preserves the current behaviour: deactivate instead of
 * deleting when the customer still has transactions.
 * `hard` removes the row and rejects with 409 when transactions exist.
 */
export const customerDeleteQuerySchema = z.object({
  mode: z.enum(['soft', 'hard']).default('soft'),
  syncRouter: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? true : v === 'true')),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type ClientLoginInput = z.infer<typeof clientLoginSchema>;
export type RouterInput = z.infer<typeof routerSchema>;
export type PackageInput = z.infer<typeof packageSchema>;
export type CustomerInput = z.infer<typeof customerSchema>;
export type GenerateInvoicesInput = z.infer<typeof generateInvoicesSchema>;
export type FiberRouteInput = z.infer<typeof fiberRouteSchema>;
export type FiberOdpInput = z.infer<typeof fiberOdpSchema>;
export type JobListQuery = z.infer<typeof jobListQuerySchema>;
export type ActivityListQuery = z.infer<typeof activityListQuerySchema>;
export type AdminListQuery = z.infer<typeof adminListQuerySchema>;
