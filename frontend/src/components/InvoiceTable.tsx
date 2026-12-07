import type { Transaction } from '../types';
import { Badge } from './Badge';
import { Button } from './Button';
import { Spinner } from './PageHeader';
import { formatCurrency, formatDate, periodLabel } from '../utils/format';

interface InvoiceTableProps {
  loading: boolean;
  transactions: Transaction[];
  onPay: (tx: Transaction) => void;
  onDelete: (tx: Transaction) => void;
}

export function InvoiceTable({ loading, transactions, onPay, onDelete }: InvoiceTableProps) {
  if (loading) return <Spinner />;

  return (
    <div className="table-wrap">
      {transactions.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">Tidak ada tagihan ditemukan.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>No. Invoice</th>
              <th>Pelanggan</th>
              <th>Periode</th>
              <th>Jumlah</th>
              <th>Status</th>
              <th>Metode</th>
              <th>Tgl Bayar</th>
              <th className="text-right">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {transactions.map((tx) => (
              <tr key={tx.id}>
                <td className="font-mono text-xs">{tx.invoiceNumber}</td>
                <td>
                  <div className="font-medium text-slate-900">{tx.customer?.name ?? '-'}</div>
                  <div className="text-xs text-slate-500">{tx.customer?.pppoeUsername}</div>
                </td>
                <td className="text-sm">{periodLabel(tx.periodMonth, tx.periodYear)}</td>
                <td className="font-medium">{formatCurrency(tx.amount)}</td>
                <td>
                  <Badge status={tx.paymentStatus} />
                </td>
                <td className="text-xs">{tx.paymentMethod ?? '-'}</td>
                <td className="text-xs">{tx.paidAt ? formatDate(tx.paidAt) : '-'}</td>
                <td className="text-right">
                  <div className="flex justify-end gap-1.5">
                    {tx.paymentStatus !== 'SUCCESS' && (
                      <Button size="sm" variant="success" onClick={() => onPay(tx)}>
                        Bayar
                      </Button>
                    )}
                    {tx.paymentStatus !== 'SUCCESS' && (
                      <Button size="sm" variant="danger" onClick={() => onDelete(tx)}>
                        Hapus
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
