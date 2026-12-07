export type AdminRole = 'SUPER_ADMIN' | 'ADMIN' | 'TECHNICIAN';
export type CustomerStatus = 'ACTIVE' | 'ISOLATED' | 'INACTIVE';
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'EXPIRED' | 'FAILED';
export type InvoiceStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'CANCELLED';

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: AdminRole;
  isActive?: boolean;
  createdAt?: string;
}

export interface Package {
  id: string;
  name: string;
  /** PPP profile name on the router (PPP > Profiles). */
  mikrotikProfileName: string;
  price: string | number;
  /** RouterOS rate-limit source, e.g. "20M/20M". */
  speedLimit: string;
  isActive: boolean;
  /** "billing" when this app created/manages the profile; null when manual. */
  pppProfileOwner?: string | null;
  /** Name of the profile the app last synced — detects renames. */
  pppSyncedName?: string | null;
  /** Optional PPP gateway subnet, e.g. "10.10.20.1/24". */
  pppLocalAddress?: string | null;
  createdAt?: string;
  updatedAt?: string;
  _count?: { customers: number };
}

/** A `/ppp/profile` entry read live from the router. */
export interface PppProfile {
  id: string;
  name: string;
  rateLimit: string;
  localAddress: string;
  comment: string;
}

export interface PppProfileBundle {
  routerId: string | null;
  routerName?: string | null;
  /** false when no router is reachable; `profiles` is then empty. */
  sync: boolean;
  error?: string;
  profiles: PppProfile[];
}

export interface MikrotikRouter {
  id: string;
  name: string;
  ipAddress: string;
  apiUsername: string;
  apiPort: number;
  isActive: boolean;
  createdAt?: string;
  _count?: { customers: number };
}

export interface Customer {
  id: string;
  packageId: string;
  routerId: string | null;
  name: string;
  phoneNumber: string;
  address: string;
  odpName: string;
  odpPort: number;
  opticalPower: string;
  /** Optional link to a manually placed ODP on the fiber map. */
  odpId?: string | null;
  pppoeUsername: string;
  status: CustomerStatus;
  dueDate: number;
  createdAt?: string;
  package?: Pick<Package, 'id' | 'name' | 'price' | 'mikrotikProfileName'>;
  router?: { id: string; name: string } | null;
  transactions?: Transaction[];
}

export interface Transaction {
  id: string;
  customerId: string;
  invoiceNumber: string;
  periodMonth: number;
  periodYear: number;
  amount: string | number;
  invoiceStatus: InvoiceStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: string | null;
  paidAt: string | null;
  dueDate?: number | null;
  createdAt: string;
  customer?: {
    id: string;
    name: string;
    pppoeUsername: string;
    phoneNumber: string;
    status: CustomerStatus;
    package?: Pick<Package, 'id' | 'name' | 'price'>;
  };
}

export interface DashboardStats {
  period: { month: number; year: number };
  customers: { total: number; active: number; isolated: number; inactive: number };
  packages: number;
  routers: number;
  revenue: { thisMonth: number; paidInvoices: number; unbilled: number; pending: number };
  recentPayments: Array<{
    id: string;
    invoiceNumber: string;
    amount: number;
    customerName: string;
    pppoeUsername: string;
    paidAt: string;
    paymentMethod: string | null;
  }>;
  trend: Array<{ year: number; month: number; total: number }>;
}

// ---- Network map (FTTH topology) ----
export type NetworkNodeKind = 'SERVER' | 'OLT' | 'ODP' | 'CLIENT';

export interface NetworkNode {
  id: string;
  kind: NetworkNodeKind;
  label: string;
  detail?: string;
  status?: CustomerStatus | 'ACTIVE' | 'INACTIVE';
}

export interface NetworkEdge {
  id: string;
  source: string;
  target: string;
  kind: 'FO';
}

export interface NetworkMap {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
  summary: { server: number; olt: number; odp: number; client: number };
}

// ---- Fiber map (geographic FTTH view) ----
export type FiberPointKind = 'OLT' | 'ODP' | 'CLIENT';

export interface FiberPoint {
  id: string;
  kind: FiberPointKind;
  label: string;
  detail?: string;
  status: string;
  lat: number;
  lng: number;
}

export type FiberWaypoint = [number, number];

export interface FiberEdge {
  id: string;
  source: string;
  target: string;
  kind: 'FO';
  /** Drawn polyline [[lat,lng],...]; null => FE draws a straight line. */
  waypoints: FiberWaypoint[] | null;
  /** Saved FiberRoute id (null when auto-generated). */
  routeId: string | null;
  /** Custom polyline color for drawn routes. */
  color: string | null;
  /** Estimated cable length in meters (drawn routes only). */
  lengthMeter: number | null;
}

export interface FiberMap {
  points: FiberPoint[];
  edges: FiberEdge[];
  bounds: { minLat: number; minLng: number; maxLat: number; maxLng: number } | null;
  summary: { olt: number; odp: number; client: number; withCoordinates: number };
}

// ---- Manually drawn fiber-optic cable routes ----
export type FiberRouteSourceType = 'OLT' | 'ODP' | 'CLIENT';
export type FiberRouteTargetType = 'ODP' | 'CLIENT' | 'CUSTOM';

export interface FiberRoute {
  id: string;
  name: string;
  sourceType: FiberRouteSourceType;
  sourceId: string;
  targetType: FiberRouteTargetType;
  targetId: string | null;
  cableType: string;
  coreCount: number | null;
  lengthMeter: number | null;
  waypoints: FiberWaypoint[];
  color: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FiberRouteInput {
  name: string;
  sourceType: FiberRouteSourceType;
  sourceId: string;
  targetType: FiberRouteTargetType;
  targetId?: string | null;
  cableType?: string;
  coreCount?: number | null;
  lengthMeter?: number | null;
  waypoints: FiberWaypoint[];
  color?: string | null;
  notes?: string | null;
}

// ---- Manually placed Optical Distribution Points (ODP) ----

export interface FiberOdp {
  id: string;
  name: string;
  lat: number;
  lng: number;
  capacity: number | null;
  notes: string | null;
  createdAt?: string;
  updatedAt?: string;
  _count?: { customers: number };
}

export interface FiberOdpInput {
  name: string;
  lat: number;
  lng: number;
  capacity?: number | null;
  notes?: string | null;
}

export interface ActivityLog {
  id: string;
  actor: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  detail: unknown;
  createdAt: string;
}

export interface MikrotikJobRecord {
  id: string;
  jobType: string;
  customerId: string | null;
  routerId: string | null;
  attempts: number;
  maxAttempts: number;
  status: string;
  lastError: string | null;
  createdAt: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data: T;
  message?: string;
}

// ---- Client portal ----
export interface PortalCustomer {
  name: string;
  pppoeUsername: string;
  status: CustomerStatus;
  dueDate: number;
  address: string;
  odpName: string;
  odpPort: number;
  opticalPower: string;
  package: { name: string; price: number | string; speedLimit: string };
}

export interface PortalInvoice {
  id: string;
  invoiceNumber: string;
  periodMonth: number;
  periodYear: number;
  periodLabel: string;
  amount: number;
  paymentStatus: PaymentStatus;
  invoiceStatus: InvoiceStatus;
  paymentMethod: string | null;
  paidAt: string | null;
  dueDate: number | null;
  createdAt: string;
}

export interface PortalSummary {
  customer: PortalCustomer | null;
  unpaidInvoice: {
    id: string;
    invoiceNumber: string;
    periodLabel: string;
    amount: number;
    paymentStatus: PaymentStatus;
  } | null;
  totalPaid: number;
  paidCount: number;
}
