import { useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { transactionApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import { MONTH_NAMES } from '../utils/format';
import { toast } from '../stores/toastStore';

interface GenerateInvoiceModalProps {
  open: boolean;
  defaultMonth: number;
  defaultYear: number;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}

export function GenerateInvoiceModal({
  open,
  defaultMonth,
  defaultYear,
  onClose,
  onDone,
}: GenerateInvoiceModalProps) {
  const [month, setMonth] = useState(defaultMonth);
  const [year, setYear] = useState(defaultYear);
  const [onlyActive, setOnlyActive] = useState(true);
  const [loading, setLoading] = useState(false);

  const onSubmit = async () => {
    setLoading(true);
    try {
      const res = await transactionApi.generate({
        periodMonth: month,
        periodYear: year,
        onlyActive,
      });
      toast.success(res.data.message ?? 'Tagihan berhasil dibuat');
      onClose();
      await onDone();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal open={open} title="Generate Tagihan Bulanan" onClose={onClose}>
      <p className="mb-4 text-sm text-slate-600">
        Sistem akan membuat invoice untuk seluruh pelanggan yang belum memiliki tagihan pada
        periode terpilih. Nomor invoice berformat <span className="font-mono">INV/YYYYMM/XXXX</span>.
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Bulan</label>
          <select className="input" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
            {MONTH_NAMES.map((m, idx) => (
              <option key={m} value={idx + 1}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Tahun</label>
          <input
            type="number"
            className="input"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          />
        </div>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={onlyActive}
          onChange={(e) => setOnlyActive(e.target.checked)}
          className="rounded border-slate-300"
        />
        Hanya pelanggan aktif
      </label>
      <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
        <Button variant="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button onClick={onSubmit} loading={loading}>
          Generate
        </Button>
      </div>
    </Modal>
  );
}
