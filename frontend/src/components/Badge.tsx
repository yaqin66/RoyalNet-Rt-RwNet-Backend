import type { ReactNode } from 'react';
import clsx from 'clsx';

interface BadgeProps {
  status?: string | null;
  children?: ReactNode;
  className?: string;
}

const statusStyles: Record<string, string> = {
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
  QUEUED: 'bg-blue-100 text-blue-800',
  PROCESSING: 'bg-indigo-100 text-indigo-800',
  DONE: 'bg-emerald-100 text-emerald-800',
};

const labelMap: Record<string, string> = {
  ACTIVE: 'Aktif',
  ISOLATED: 'Terisolir',
  INACTIVE: 'Nonaktif',
  PENDING: 'Belum Dibayar',
  SUCCESS: 'Lunas',
  EXPIRED: 'Kadaluarsa',
  FAILED: 'Gagal',
  UNPAID: 'Belum Dibayar',
  PAID: 'Lunas',
  CANCELLED: 'Dibatalkan',
  QUEUED: 'Menunggu',
  PROCESSING: 'Diproses',
  DONE: 'Selesai',
};

export function Badge({ status, children, className }: BadgeProps) {
  const style = status ? statusStyles[status] ?? 'bg-slate-100 text-slate-700' : 'bg-slate-100 text-slate-700';
  const label = children ?? (status ? labelMap[status] ?? status : '');
  return <span className={clsx('badge', style, className)}>{label}</span>;
}
