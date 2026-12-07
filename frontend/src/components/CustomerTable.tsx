import type { Customer } from '../types';
import { Badge } from './Badge';
import { Button } from './Button';
import { Spinner } from './PageHeader';
import { formatCurrency, formatDate } from '../utils/format';

interface CustomerTableProps {
  loading: boolean;
  customers: Customer[];
  onEdit: (c: Customer) => void;
  onDelete: (c: Customer) => void;
  onIsolate: (c: Customer) => void;
  onActivate: (c: Customer) => void;
}

export function CustomerTable({
  loading,
  customers,
  onEdit,
  onDelete,
  onIsolate,
  onActivate,
}: CustomerTableProps) {
  if (loading) return <Spinner />;

  return (
    <div className="table-wrap">
      {customers.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">Tidak ada pelanggan ditemukan.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Pelanggan</th>
              <th>PPPoE</th>
              <th>Paket</th>
              <th>ODP</th>
              <th>Redaman</th>
              <th>Jatuh Tempo</th>
              <th>Status</th>
              <th className="text-right">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {customers.map((c) => (
              <tr key={c.id}>
                <td>
                  <div className="font-medium text-slate-900">{c.name}</div>
                  <div className="text-xs text-slate-500">{c.phoneNumber}</div>
                </td>
                <td className="font-mono text-xs">{c.pppoeUsername}</td>
                <td>
                  <div className="text-sm">{c.package?.name ?? '-'}</div>
                  <div className="text-xs text-slate-500">
                    {formatCurrency(c.package?.price ?? 0)}
                  </div>
                </td>
                <td className="text-xs">
                  {c.odpName} : {c.odpPort}
                </td>
                <td className="text-xs">{c.opticalPower}</td>
                <td className="text-xs">
                  Tanggal {c.dueDate}
                  {c.createdAt ? <div className="text-slate-400">{formatDate(c.createdAt)}</div> : null}
                </td>
                <td>
                  <Badge status={c.status} />
                </td>
                <td className="text-right">
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {c.status === 'ACTIVE' ? (
                      <Button size="sm" variant="secondary" onClick={() => onIsolate(c)}>
                        Isolir
                      </Button>
                    ) : (
                      <Button size="sm" variant="success" onClick={() => onActivate(c)}>
                        Aktifkan
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" onClick={() => onEdit(c)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => onDelete(c)}>
                      Hapus
                    </Button>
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
