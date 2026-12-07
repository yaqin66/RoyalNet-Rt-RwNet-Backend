import { useCallback, useEffect, useState } from 'react';
import { transactionApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { Transaction } from '../types';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { InvoiceTable } from '../components/InvoiceTable';
import { GenerateInvoiceModal } from '../components/GenerateInvoiceModal';
import { ManualPaymentModal } from '../components/ManualPaymentModal';
import { MONTH_NAMES } from '../utils/format';
import { toast } from '../stores/toastStore';
import { confirm } from '../stores/confirmStore';

const STATUS_FILTERS = [
  { value: '', label: 'Semua Status' },
  { value: 'PENDING', label: 'Belum Dibayar' },
  { value: 'SUCCESS', label: 'Lunas' },
  { value: 'EXPIRED', label: 'Kadaluarsa' },
  { value: 'FAILED', label: 'Gagal' },
];

export function InvoicesPage() {
  const current = new Date();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState<number | ''>(current.getMonth() + 1);
  const [yearFilter, setYearFilter] = useState<number>(current.getFullYear());
  const [search, setSearch] = useState('');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [autoLoading, setAutoLoading] = useState(false);
  const [payTarget, setPayTarget] = useState<Transaction | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await transactionApi.list({
        status: statusFilter || undefined,
        periodMonth: monthFilter === '' ? undefined : monthFilter,
        periodYear: monthFilter === '' ? undefined : yearFilter,
        search: search || undefined,
      });
      setTransactions(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, monthFilter, yearFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const onDelete = async (tx: Transaction) => {
    const ok = await confirm({
      title: 'Hapus tagihan?',
      description: `Tagihan ${tx.invoiceNumber} akan dihapus permanen. Tindakan ini tidak dapat dibatalkan.`,
      confirmLabel: 'Ya, Hapus',
    });
    if (!ok) return;
    try {
      await transactionApi.remove(tx.id);
      toast.success('Tagihan dihapus');
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const onAutoBilling = async () => {
    const ok = await confirm({
      title: 'Jalankan billing otomatis?',
      description:
        'Sistem akan membuat tagihan untuk seluruh pelanggan aktif yang belum memiliki tagihan pada periode bulan ini.',
      confirmLabel: 'Ya, Jalankan',
      variant: 'warning',
    });
    if (!ok) return;
    setAutoLoading(true);
    try {
      const res = await transactionApi.runAutoBilling({});
      toast.success(res.data.message ?? 'Billing otomatis selesai');
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setAutoLoading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Tagihan & Pembayaran"
        subtitle="Kelola invoice bulanan dan pembayaran pelanggan"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onAutoBilling} loading={autoLoading}>
              Billing Otomatis
            </Button>
            <Button onClick={() => setGenerateOpen(true)}>+ Generate Tagihan</Button>
          </div>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input
          className="input"
          placeholder="Cari no. invoice / pelanggan..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="input"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <select
          className="input"
          value={monthFilter}
          onChange={(e) => setMonthFilter(e.target.value === '' ? '' : Number(e.target.value))}
        >
          <option value="">Semua Bulan</option>
          {MONTH_NAMES.map((m, idx) => (
            <option key={m} value={idx + 1}>
              {m}
            </option>
          ))}
        </select>
        <select
          className="input"
          value={yearFilter}
          onChange={(e) => setYearFilter(Number(e.target.value))}
        >
          {[current.getFullYear() - 1, current.getFullYear(), current.getFullYear() + 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      <InvoiceTable
        loading={loading}
        transactions={transactions}
        onPay={setPayTarget}
        onDelete={onDelete}
      />

      <GenerateInvoiceModal
        open={generateOpen}
        defaultMonth={current.getMonth() + 1}
        defaultYear={current.getFullYear()}
        onClose={() => setGenerateOpen(false)}
        onDone={load}
      />

      <ManualPaymentModal
        transaction={payTarget}
        onClose={() => setPayTarget(null)}
        onDone={load}
      />
    </div>
  );
}
