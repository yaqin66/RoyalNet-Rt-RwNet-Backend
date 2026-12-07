import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { dashboardApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { DashboardStats } from '../types';
import { PageHeader, Spinner } from '../components/PageHeader';
import { Badge } from '../components/Badge';
import { NetworkMap } from '../components/NetworkMap';
import { formatCurrency, formatDateTime, periodLabel } from '../utils/format';
import { toast } from '../stores/toastStore';

interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  toneClass: string;
}

function StatCard({ label, value, hint, toneClass }: StatCardProps) {
  return (
    <div className="card">
      <p className="text-sm font-medium text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p>
      {hint && <span className={`badge mt-3 ${toneClass}`}>{hint}</span>}
    </div>
  );
}

export function DashboardPage() {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await dashboardApi.stats();
        setStats(res.data.data);
      } catch (err) {
        toast.error(getErrorMessage(err));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, []);

  if (loading) return <Spinner />;
  if (!stats) return <p className="text-sm text-slate-500">Data tidak tersedia.</p>;

  const chartData = stats.trend.map((t) => ({
    name: `${periodLabel(t.month, t.year).slice(0, 3)} ${String(t.year).slice(2)}`,
    total: t.total,
  }));

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle={`Ringkasan periode ${periodLabel(stats.period.month, stats.period.year)}`}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Pelanggan Aktif"
          value={String(stats.customers.active)}
          hint={`${stats.customers.total} total pelanggan`}
          toneClass="bg-emerald-50 text-emerald-700"
        />
        <StatCard
          label="Pelanggan Terisolir"
          value={String(stats.customers.isolated)}
          hint="Perlu tindak lanjut"
          toneClass="bg-amber-50 text-amber-700"
        />
        <StatCard
          label="Pendapatan Bulan Ini"
          value={formatCurrency(stats.revenue.thisMonth)}
          hint={`${stats.revenue.paidInvoices} tagihan lunas`}
          toneClass="bg-brand-50 text-brand-700"
        />
        <StatCard
          label="Tagihan Belum Dibayar"
          value={String(stats.revenue.unbilled)}
          hint={`${stats.revenue.pending} menunggu pembayaran`}
          toneClass="bg-slate-100 text-slate-700"
        />
      </div>

      <DashboardCharts stats={stats} chartData={chartData} />

      <div className="mt-6">
        <NetworkMap />
      </div>
    </div>
  );
}

function DashboardCharts({
  stats,
  chartData,
}: {
  stats: DashboardStats;
  chartData: Array<{ name: string; total: number }>;
}) {
  return (
    <>
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="card lg:col-span-2">
          <h2 className="mb-4 text-sm font-semibold text-slate-900">Tren Pendapatan (6 Bulan)</h2>
          {chartData.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">Belum ada data pembayaran.</p>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="name" tick={{ fontSize: 12 }} stroke="#94a3b8" />
                  <YAxis
                    tick={{ fontSize: 12 }}
                    stroke="#94a3b8"
                    tickFormatter={(v) => `${Number(v) / 1000}k`}
                  />
                  <Tooltip
                    formatter={(v: number) => formatCurrency(v)}
                    contentStyle={{ borderRadius: 8, fontSize: 12 }}
                  />
                  <Bar dataKey="total" fill="#2563eb" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="card">
          <h2 className="mb-4 text-sm font-semibold text-slate-900">Pembayaran Terbaru</h2>
          {stats.recentPayments.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">Belum ada pembayaran.</p>
          ) : (
            <ul className="space-y-4">
              {stats.recentPayments.map((p) => (
                <li key={p.id} className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-800">{p.customerName}</p>
                    <p className="truncate text-xs text-slate-500">{p.invoiceNumber}</p>
                    <p className="text-xs text-slate-400">{formatDateTime(p.paidAt)}</p>
                  </div>
                  <span className="whitespace-nowrap text-sm font-semibold text-emerald-600">
                    {formatCurrency(p.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="card flex items-center justify-between">
          <div>
            <p className="text-sm text-slate-500">Total Pelanggan</p>
            <p className="text-xl font-semibold text-slate-900">{stats.customers.total}</p>
          </div>
          <Badge>Total</Badge>
        </div>
        <div className="card flex items-center justify-between">
          <div>
            <p className="text-sm text-slate-500">Paket Internet</p>
            <p className="text-xl font-semibold text-slate-900">{stats.packages}</p>
          </div>
          <Badge>Paket</Badge>
        </div>
        <div className="card flex items-center justify-between">
          <div>
            <p className="text-sm text-slate-500">Router Aktif</p>
            <p className="text-xl font-semibold text-slate-900">{stats.routers}</p>
          </div>
          <Badge>Router</Badge>
        </div>
      </div>
    </>
  );
}
