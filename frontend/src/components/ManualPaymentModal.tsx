import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { transactionApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import { formatCurrency, periodLabel } from '../utils/format';
import { toast } from '../stores/toastStore';
import type { Transaction } from '../types';

interface ManualPaymentModalProps {
  transaction: Transaction | null;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}

const METHODS = ['Transfer Bank', 'Tunai', 'QRIS Manual', 'E-Wallet'];

export function ManualPaymentModal({ transaction, onClose, onDone }: ManualPaymentModalProps) {
  const [paymentMethod, setPaymentMethod] = useState(METHODS[0]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (transaction) setPaymentMethod(METHODS[0]);
  }, [transaction]);

  const onSubmit = async () => {
    if (!transaction) return;
    setLoading(true);
    try {
      await transactionApi.manualPayment(transaction.id, paymentMethod);
      toast.success('Pembayaran dicatat, pelanggan diaktifkan kembali');
      onClose();
      await onDone();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={Boolean(transaction)}
      title="Catat Pembayaran Manual"
      onClose={onClose}
      size="sm"
    >
      {transaction && (
        <div className="space-y-4">
          <div className="space-y-2 rounded-lg bg-slate-50 p-4 text-sm">
            <Row label="Invoice" value={<span className="font-mono">{transaction.invoiceNumber}</span>} />
            <Row label="Pelanggan" value={transaction.customer?.name ?? '-'} />
            <Row label="Periode" value={periodLabel(transaction.periodMonth, transaction.periodYear)} />
            <Row
              label="Jumlah"
              value={
                <span className="font-semibold text-brand-700">
                  {formatCurrency(transaction.amount)}
                </span>
              }
            />
          </div>

          <div>
            <label className="label">Metode Pembayaran</label>
            <select
              className="input"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
            >
              {METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>

          <p className="text-xs text-slate-500">
            Setelah disimpan, status transaksi menjadi LUNAS dan pelanggan otomatis diaktifkan
            kembali di router melalui antrean BullMQ.
          </p>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <Button variant="secondary" onClick={onClose}>
              Batal
            </Button>
            <Button variant="success" onClick={onSubmit} loading={loading}>
              Tandai Lunas
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between">
      <span className="text-slate-500">{label}</span>
      <span className="font-medium text-slate-800">{value}</span>
    </div>
  );
}
