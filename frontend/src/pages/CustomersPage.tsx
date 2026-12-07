import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { customerApi, packageApi, routerApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { Customer, CustomerStatus, MikrotikRouter, Package } from '../types';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { CustomerForm } from '../components/CustomerForm';
import { CustomerTable } from '../components/CustomerTable';
import { toast } from '../stores/toastStore';
import { confirm } from '../stores/confirmStore';

const STATUS_FILTERS: Array<{ value: '' | CustomerStatus; label: string }> = [
  { value: '', label: 'Semua Status' },
  { value: 'ACTIVE', label: 'Aktif' },
  { value: 'ISOLATED', label: 'Terisolir' },
  { value: 'INACTIVE', label: 'Nonaktif' },
];

export function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [packages, setPackages] = useState<Package[]>([]);
  const [routers, setRouters] = useState<MikrotikRouter[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [statusFilter, setStatusFilter] = useState<'' | CustomerStatus>('');
  const [search, setSearch] = useState('');

  const form = useForm<Record<string, unknown>>();

  const loadCustomers = useCallback(async () => {
    try {
      const res = await customerApi.list({
        status: statusFilter || undefined,
        search: search || undefined,
      });
      setCustomers(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  useEffect(() => {
    const loadRefs = async () => {
      try {
        const [pkgRes, routerRes] = await Promise.all([packageApi.list(), routerApi.list()]);
        setPackages(pkgRes.data.data);
        setRouters(routerRes.data.data);
      } catch (err) {
        toast.error(getErrorMessage(err));
      }
    };
    void loadRefs();
  }, []);

  const openCreate = () => {
    setEditing(null);
    form.reset({ status: 'ACTIVE', dueDate: 10, odpPort: 1 });
    setModalOpen(true);
  };

  const openEdit = (customer: Customer) => {
    setEditing(customer);
    form.reset({
      name: customer.name,
      packageId: customer.packageId,
      routerId: customer.routerId ?? '',
      phoneNumber: customer.phoneNumber,
      address: customer.address,
      odpName: customer.odpName,
      odpPort: customer.odpPort,
      opticalPower: customer.opticalPower,
      pppoeUsername: customer.pppoeUsername,
      pppoePassword: '',
      status: customer.status,
      dueDate: customer.dueDate,
    });
    setModalOpen(true);
  };

  const onSubmit = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const payload = { ...values };
      if (editing && !payload.pppoePassword) delete payload.pppoePassword;
      if (!payload.routerId) payload.routerId = null;
      if (payload.odpPort) payload.odpPort = Number(payload.odpPort);
      if (payload.dueDate) payload.dueDate = Number(payload.dueDate);

      if (editing) {
        await customerApi.update(editing.id, payload);
        toast.success('Pelanggan berhasil diperbarui');
      } else {
        await customerApi.create(payload);
        toast.success('Pelanggan dibuat & akun PPPoE dikirim ke router');
      }
      setModalOpen(false);
      await loadCustomers();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  /**
   * Runs a mutation and refreshes the list. Prefers an explicit `successMessage`
   * but falls back to the message returned by the API — some endpoints report a
   * different outcome than the one the caller assumed (e.g. deleting a customer
   * that still has transactions deactivates them instead of removing the row).
   */
  const runAction = async (
    fn: () => Promise<{ data: { message?: string } }>,
    successMessage?: string,
  ) => {
    try {
      const res = await fn();
      toast.success(successMessage ?? res.data.message ?? 'Berhasil');
      await loadCustomers();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <div>
      <PageHeader
        title="Manajemen Pelanggan"
        subtitle="Data pelanggan, PPPoE, dan status koneksi"
        actions={<Button onClick={openCreate}>+ Tambah Pelanggan</Button>}
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          className="input sm:max-w-xs"
          placeholder="Cari nama / PPPoE / telepon / ODP..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="input sm:max-w-[200px]"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as '' | CustomerStatus)}
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </div>

      <CustomerTable
        loading={loading}
        customers={customers}
        onEdit={openEdit}
        onDelete={(c) => {
          void (async () => {
            const ok = await confirm({
              title: 'Hapus pelanggan?',
              description: `Pelanggan "${c.name}" akan dihapus permanen. Tindakan ini tidak dapat dibatalkan. Catatan: pelanggan yang masih memiliki riwayat transaksi tidak dapat dihapus dan statusnya akan diubah menjadi Nonaktif.`,
              confirmLabel: 'Ya, Hapus',
            });
            if (!ok) return;
            // No explicit message on purpose: the API tells us whether the row was
            // truly deleted or merely deactivated, so the toast stays truthful.
            await runAction(() => customerApi.remove(c.id));
          })();
        }}
        onIsolate={(c) => {
          void (async () => {
            const ok = await confirm({
              title: 'Isolir pelanggan?',
              description: `Pelanggan "${c.name}" akan dipindahkan ke profil isolir dan koneksinya diputus sementara.`,
              confirmLabel: 'Ya, Isolir',
              variant: 'warning',
            });
            if (!ok) return;
            await runAction(() => customerApi.isolate(c.id), `Pelanggan ${c.name} diisolir`);
          })();
        }}
        onActivate={(c) =>
          void runAction(() => customerApi.activate(c.id), `Pelanggan ${c.name} diaktifkan`)
        }
      />
      <Modal
        open={modalOpen}
        title={editing ? 'Edit Pelanggan' : 'Tambah Pelanggan'}
        onClose={() => setModalOpen(false)}
        size="lg"
      >
        <CustomerForm
          form={form}
          editing={editing}
          packages={packages}
          routers={routers}
          saving={saving}
          onCancel={() => setModalOpen(false)}
          onSubmit={onSubmit}
        />
      </Modal>
    </div>
  );
}
