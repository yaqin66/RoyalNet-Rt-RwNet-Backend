import { useCallback, useEffect, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { routerApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { MikrotikRouter } from '../types';
import { PageHeader, Spinner } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { Badge } from '../components/Badge';
import { toast } from '../stores/toastStore';
import { confirm } from '../stores/confirmStore';

export interface RouterForm {
  name: string;
  ipAddress: string;
  apiUsername: string;
  apiPassword: string;
  apiPort: number;
  isActive: boolean;
}

export function RoutersPage() {
  const [routers, setRouters] = useState<MikrotikRouter[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MikrotikRouter | null>(null);
  const [saving, setSaving] = useState(false);
  const [pingResult, setPingResult] = useState<Record<string, string>>({});

  const form = useForm<RouterForm>();

  const load = useCallback(async () => {
    try {
      const res = await routerApi.list();
      setRouters(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.reset({
      name: '',
      ipAddress: '',
      apiUsername: 'admin',
      apiPassword: '',
      apiPort: 8728,
      isActive: true,
    });
    setModalOpen(true);
  };

  const openEdit = (router: MikrotikRouter) => {
    setEditing(router);
    form.reset({
      name: router.name,
      ipAddress: router.ipAddress,
      apiUsername: router.apiUsername,
      apiPassword: '',
      apiPort: router.apiPort,
      isActive: router.isActive,
    });
    setModalOpen(true);
  };

  const onSubmit = async (values: RouterForm) => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = { ...values, apiPort: Number(values.apiPort) };
      if (editing && !payload.apiPassword) delete payload.apiPassword;

      if (editing) {
        await routerApi.update(editing.id, payload);
        toast.success('Router berhasil diperbarui');
      } else {
        await routerApi.create(payload);
        toast.success('Router berhasil ditambahkan');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const onPing = async (router: MikrotikRouter) => {
    setPingResult((prev) => ({ ...prev, [router.id]: 'Menguji...' }));
    try {
      const res = await routerApi.ping(router.id);
      const data = res.data.data;
      setPingResult((prev) => ({
        ...prev,
        [router.id]: data.online
          ? `Online (${data.identity})`
          : `Tidak dapat dihubungi — ${data.error ?? 'tidak diketahui'}`,
      }));
      if (data.online) toast.success(`Router ${router.name} online`);
      else toast.error(`Router ${router.name}: ${data.error ?? 'tidak dapat dihubungi'}`);
    } catch (err) {
      setPingResult((prev) => ({ ...prev, [router.id]: 'Gagal' }));
      toast.error(getErrorMessage(err));
    }
  };

  const onDelete = async (router: MikrotikRouter) => {
    const ok = await confirm({
      title: 'Hapus router?',
      description: `Router "${router.name}" akan dihapus dari sistem. Pelanggan yang memakai router ini perlu ditugaskan ulang.`,
      confirmLabel: 'Ya, Hapus',
    });
    if (!ok) return;
    try {
      const res = await routerApi.remove(router.id);
      toast.success(res.data.message ?? 'Router dihapus');
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <div>
      <PageHeader
        title="Router MikroTik"
        subtitle="Kredensial API router (password disimpan terenkripsi AES-256-GCM)"
        actions={<Button onClick={openCreate}>+ Tambah Router</Button>}
      />

      <RouterTable
        loading={loading}
        routers={routers}
        pingResult={pingResult}
        onPing={onPing}
        onEdit={openEdit}
        onDelete={onDelete}
      />

      <RouterModal
        open={modalOpen}
        editing={editing}
        saving={saving}
        form={form}
        onClose={() => setModalOpen(false)}
        onSubmit={onSubmit}
      />
    </div>
  );
}

function RouterTable({
  loading,
  routers,
  pingResult,
  onPing,
  onEdit,
  onDelete,
}: {
  loading: boolean;
  routers: MikrotikRouter[];
  pingResult: Record<string, string>;
  onPing: (r: MikrotikRouter) => void;
  onEdit: (r: MikrotikRouter) => void;
  onDelete: (r: MikrotikRouter) => void;
}) {
  if (loading) return <Spinner />;

  return (
    <div className="table-wrap">
      {routers.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">Belum ada router terdaftar.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Nama</th>
              <th>Alamat IP</th>
              <th>API User</th>
              <th>Port</th>
              <th>Pelanggan</th>
              <th>Status</th>
              <th>Konektivitas</th>
              <th className="text-right">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {routers.map((router) => (
              <tr key={router.id}>
                <td className="font-medium text-slate-900">{router.name}</td>
                <td className="font-mono text-xs">{router.ipAddress}</td>
                <td className="text-xs">{router.apiUsername}</td>
                <td className="text-xs">{router.apiPort}</td>
                <td>{router._count?.customers ?? 0}</td>
                <td>
                  <Badge status={router.isActive ? 'ACTIVE' : 'INACTIVE'}>
                    {router.isActive ? 'Aktif' : 'Nonaktif'}
                  </Badge>
                </td>
                <td className="text-xs text-slate-600">{pingResult[router.id] ?? '-'}</td>
                <td className="text-right">
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="secondary" onClick={() => onPing(router)}>
                      Tes
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => onEdit(router)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => onDelete(router)}>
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

function RouterModal({
  open,
  editing,
  saving,
  form,
  onClose,
  onSubmit,
}: {
  open: boolean;
  editing: MikrotikRouter | null;
  saving: boolean;
  form: UseFormReturn<RouterForm>;
  onClose: () => void;
  onSubmit: (values: RouterForm) => void | Promise<void>;
}) {
  const { register, handleSubmit, formState: { errors } } = form;

  return (
    <Modal open={open} title={editing ? 'Edit Router' : 'Tambah Router'} onClose={onClose}>
      <form id="router-form" onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Nama Router</label>
            <input
              className="input"
              placeholder="Core Router Area A"
              {...register('name', { required: 'Nama router wajib diisi' })}
            />
            {errors.name && <p className="field-error">{errors.name.message}</p>}
          </div>
          <div>
            <label className="label">Alamat IP</label>
            <input
              className="input font-mono"
              placeholder="192.168.88.1"
              {...register('ipAddress', { required: 'Alamat IP wajib diisi' })}
            />
            {errors.ipAddress && <p className="field-error">{errors.ipAddress.message}</p>}
          </div>
          <div>
            <label className="label">API Username</label>
            <input className="input" {...register('apiUsername', { required: 'Username API wajib diisi' })} />
            {errors.apiUsername && <p className="field-error">{errors.apiUsername.message}</p>}
          </div>
          <div>
            <label className="label">API Password</label>
            <input
              type="password"
              className="input"
              placeholder={editing ? 'Kosongkan bila tidak diubah' : '••••••'}
              {...register('apiPassword', { required: editing ? false : 'Password API wajib diisi' })}
            />
            {errors.apiPassword && <p className="field-error">{errors.apiPassword.message}</p>}
          </div>
          <div>
            <label className="label">API Port</label>
            <input
              type="number"
              className="input"
              {...register('apiPort', { valueAsNumber: true, min: 1, max: 65535 })}
            />
            {errors.apiPort && <p className="field-error">{errors.apiPort.message}</p>}
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm text-slate-700">
            <input type="checkbox" className="rounded border-slate-300" {...register('isActive')} />
            Router aktif
          </label>
        </div>
      </form>
      <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
        <Button variant="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button type="submit" form="router-form" loading={saving}>
          Simpan
        </Button>
      </div>
    </Modal>
  );
}
