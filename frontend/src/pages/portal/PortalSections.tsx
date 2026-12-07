import type { PortalCustomer, PortalInvoice } from '../../types';
import { Badge } from '../../components/Badge';
import { formatCurrency, formatDate } from '../../utils/format';

export function PortalServiceDetails({ profile }: { profile: PortalCustomer }) {
  return (
    <section className="card">
      <h2 className="mb-3 text-sm font-semibold text-slate-900">Detail Layanan</h2>
      <dl className="space-y-2 text-sm">
        <DetailRow
          label="Paket"
          value={`${profile.package.name} (${profile.package.speedLimit})`}
        />
        <DetailRow label="Username PPPoE" value={profile.pppoeUsername} mono />
        <DetailRow label="Alamat" value={profile.address} />
        <DetailRow label="ODP" value={`${profile.odpName} (Port ${profile.odpPort ?? '-'})`} />
        <DetailRow label="Redaman Optik" value={profile.opticalPower} />
      </dl>
    </section>
  );
}

export function PortalInvoiceHistory({
  invoices,
  totalPaid,
}: {
  invoices: PortalInvoice[];
  totalPaid: number;
}) {
  return (
    <section className="card">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">Riwayat Tagihan</h2>
        <span className="text-xs text-slate-500">Total {formatCurrency(totalPaid)}</span>
      </div>

      {invoices.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">Belum ada riwayat tagihan.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {invoices.map((inv) => (
            <li key={inv.id} className="flex items-center justify-between py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-800">{inv.periodLabel}</p>
                <p className="truncate font-mono text-xs text-slate-500">{inv.invoiceNumber}</p>
                {inv.paidAt && (
                  <p className="text-xs text-slate-400">Dibayar {formatDate(inv.paidAt)}</p>
                )}
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="text-sm font-semibold text-slate-800">
                  {formatCurrency(inv.amount)}
                </span>
                <Badge status={inv.paymentStatus} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-center text-[11px] text-slate-400">
        Menampilkan {invoices.length} tagihan terakhir
      </p>
    </section>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-slate-500">{label}</dt>
      <dd className={`text-right font-medium text-slate-800 ${mono ? 'font-mono text-xs' : ''}`}>
        {value || '-'}
      </dd>
    </div>
  );
}
