import { useCallback, useEffect, useState } from 'react';
import { portalApi } from '../../services/portalApi';
import { getErrorMessage } from '../../services/api';
import { usePortalStore } from '../../stores/portalStore';
import { toast } from '../../stores/toastStore';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { Spinner } from '../../components/PageHeader';
import { formatCurrency, initials } from '../../utils/format';
import type { PortalInvoice, PortalSummary } from '../../types';
import { PortalInvoiceHistory, PortalServiceDetails } from './PortalSections';

export function PortalHomePage() {
  const { customer, logout, setSession, token } = usePortalStore();
  const [summary, setSummary] = useState<PortalSummary | null>(null);
  const [invoices, setInvoices] = useState<PortalInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);

  const load = useCallback(async () => {
    try {
      const [summaryRes, invoicesRes] = await Promise.all([
        portalApi.summary(),
        portalApi.invoices(),
      ]);
      setSummary(summaryRes.data.data);
      setInvoices(invoicesRes.data.data);

      const fresh = summaryRes.data.data.customer;
      if (fresh && token) setSession(token, fresh);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [setSession, token]);

  useEffect(() => {
    void load();
  }, [load]);

  const onPay = async () => {
    setPaying(true);
    try {
      const res = await portalApi.createPayment();
      const { snapToken, redirectUrl } = res.data.data;

      if (window.snap) {
        window.snap.pay(snapToken, {
          onSuccess: () => {
            toast.success('Pembayaran berhasil! Internet Anda diaktifkan kembali.');
            void load();
          },
          onPending: () => {
            toast.info('Menunggu pembayaran. Selesaikan sesuai instruksi.');
            void load();
          },
          onError: () => toast.error('Pembayaran gagal, silakan coba lagi.'),
          onClose: () => toast.info('Jendela pembayaran ditutup.'),
        });
      } else if (redirectUrl) {
        window.location.href = redirectUrl;
      } else {
        toast.error('Midtrans Snap tidak tersedia. Hubungi admin.');
      }
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setPaying(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-100">
        <Spinner />
      </div>
    );
  }

  const profile = summary?.customer ?? customer;
  const unpaid = summary?.unpaidInvoice ?? null;

  return (
    <div className="min-h-screen bg-slate-100 pb-10">
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-600 to-brand-800 px-5 pb-14 pt-6 text-white">
        <div className="mx-auto flex max-w-md items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/20 text-sm font-semibold">
              {profile ? initials(profile.name) : '?'}
            </div>
            <div>
              <p className="text-sm text-blue-100">Selamat datang,</p>
              <p className="font-semibold">{profile?.name ?? '-'}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-medium backdrop-blur hover:bg-white/25"
          >
            Keluar
          </button>
        </div>
      </header>

      <main className="mx-auto -mt-10 max-w-md space-y-4 px-4">
        <InvoiceCard
          unpaid={unpaid}
          status={profile?.status}
          dueDate={profile?.dueDate}
          paying={paying}
          onPay={onPay}
        />
        {profile && <PortalServiceDetails profile={profile} />}
        <PortalInvoiceHistory invoices={invoices} totalPaid={summary?.totalPaid ?? 0} />
      </main>
    </div>
  );
}

function InvoiceCard({
  unpaid,
  status,
  dueDate,
  paying,
  onPay,
}: {
  unpaid: PortalSummary['unpaidInvoice'];
  status?: string;
  dueDate?: number;
  paying: boolean;
  onPay: () => void;
}) {
  return (
    <section className="card">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">Tagihan Saat Ini</h2>
        {status && <Badge status={status} />}
      </div>

      {unpaid ? (
        <>
          <p className="text-xs text-slate-500">Periode {unpaid.periodLabel}</p>
          <p className="mt-1 text-3xl font-bold text-slate-900">{formatCurrency(unpaid.amount)}</p>
          <p className="mt-1 font-mono text-xs text-slate-500">{unpaid.invoiceNumber}</p>

          <div className="mt-4 flex items-center justify-between rounded-lg bg-amber-50 px-3 py-2">
            <span className="text-xs font-medium text-amber-800">Status: BELUM DIBAYAR</span>
            {dueDate ? (
              <span className="text-xs text-amber-700">Jatuh tempo tgl {dueDate}</span>
            ) : null}
          </div>

          <Button onClick={onPay} loading={paying} className="mt-4 w-full py-2.5">
            Bayar Sekarang
          </Button>
          <p className="mt-2 text-center text-[11px] text-slate-400">
            QRIS / Virtual Account / E-Wallet via Midtrans
          </p>
        </>
      ) : (
        <div className="rounded-lg bg-emerald-50 px-4 py-6 text-center">
          <svg
            className="mx-auto h-8 w-8 text-emerald-500"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
          <p className="mt-2 text-sm font-semibold text-emerald-800">
            Tidak ada tagihan tertunggak
          </p>
          <p className="text-xs text-emerald-700">Terima kasih, pembayaran Anda sudah lunas.</p>
        </div>
      )}
    </section>
  );
}
