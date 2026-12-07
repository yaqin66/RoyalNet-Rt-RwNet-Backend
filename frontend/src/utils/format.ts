export const formatCurrency = (value: string | number | null | undefined): string => {
  const num = Number(value ?? 0);
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number.isNaN(num) ? 0 : num);
};

export const formatNumber = (value: string | number | null | undefined): string => {
  const num = Number(value ?? 0);
  return new Intl.NumberFormat('id-ID').format(Number.isNaN(num) ? 0 : num);
};

export const formatDate = (value: string | Date | null | undefined): string => {
  if (!value) return '-';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
};

export const formatDateTime = (value: string | Date | null | undefined): string => {
  if (!value) return '-';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
};

export const MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

export const periodLabel = (month: number, year: number): string =>
  `${MONTH_NAMES[month - 1] ?? month} ${year}`;

export const statusLabel: Record<string, string> = {
  ACTIVE: 'Aktif',
  ISOLATED: 'Terisolir',
  INACTIVE: 'Nonaktif',
  PENDING: 'Belum Dibayar',
  SUCCESS: 'Lunas',
  EXPIRED: 'Kadaluarsa',
  FAILED: 'Gagal',
  UNPAID: 'Belum Dibayar',
  PAID: 'Lunas',
  PARTIAL: 'Sebagian',
  CANCELLED: 'Dibatalkan',
};

export const statusClass: Record<string, string> = {
  ACTIVE: 'bg-emerald-100 text-emerald-800',
  ISOLATED: 'bg-amber-100 text-amber-800',
  INACTIVE: 'bg-slate-200 text-slate-700',
  PENDING: 'bg-amber-100 text-amber-800',
  SUCCESS: 'bg-emerald-100 text-emerald-800',
  PAID: 'bg-emerald-100 text-emerald-800',
  UNPAID: 'bg-amber-100 text-amber-800',
  EXPIRED: 'bg-slate-200 text-slate-700',
  FAILED: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-slate-200 text-slate-700',
};

export const initials = (name: string): string =>
  name
    .split(' ')
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
