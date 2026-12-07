import { useCallback, useEffect, useState } from 'react';
import { useForm, type FieldErrors, type UseFormRegister } from 'react-hook-form';
import { packageApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { Package, PppProfileBundle } from '../types';
import { PageHeader, Spinner } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { Badge } from '../components/Badge';
import { formatCurrency } from '../utils/format';
import { toast } from '../stores/toastStore';
import { confirm } from '../stores/confirmStore';

interface PackageForm {
  name: string;
  mikrotikProfileName: string;
  price: number;
  speedLimit: string;
  pppLocalAddress?: string;
  isActive: boolean;
}

/**
 * Compare a package with what the router currently has.
 * `unknown` when the router cannot be read — never rendered as an error,
 * because a powered-off router is not a data problem.
 */
function profileState(pkg: Package, bundle: PppProfileBundle | null) {
  if (!bundle || !bundle.sync) return 'unknown' as const;
  const remote = bundle.profiles.find((p) => p.name === pkg.mikrotikProfileName);
  if (!remote) return 'missing' as const;
  if (remote.rateLimit !== pkg.speedLimit) return 'drifted' as const;
  return 'ok' as const;
}

const PROFILE_STATUS: Record<
  ReturnType<typeof profileState>,
  { label: string; status: 'ACTIVE' | 'ISOLATED' | 'INACTIVE' }
> = {
  ok: { label: 'Tersinkron', status: 'ACTIVE' },
  missing: { label: 'Belum ada di router', status: 'ISOLATED' },
  drifted: { label: 'Beda dengan router', status: 'ISOLATED' },
  unknown: { label: 'Tidak diketahui', status: 'INACTIVE' },
};

export function PackagesPage() {
  const [packages, setPackages] = useState<Package[]>([]);
  const [profiles, setProfiles] = useState<PppProfileBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Package | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<PackageForm>();

  const load = useCallback(async () => {
    try {
      const res = await packageApi.list(true);
      setPackages(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadProfiles = useCallback(async () => {
    try {
      const res = await packageApi.pppProfiles();
      setProfiles(res.data.data);
    } catch {
      // The dropdown is a convenience; failing to read the router must not
      // block the whole menu.
      setProfiles(null);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadProfiles();
  }, [load, loadProfiles]);

  const openCreate = () => {
    setEditing(null);
    reset({
      name: '',
      mikrotikProfileName: '',
      price: 0,
      speedLimit: '',
      pppLocalAddress: '',
      isActive: true,
    });
    setModalOpen(true);
  };

  const openEdit = (pkg: Package) => {
    setEditing(pkg);
    reset({
      name: pkg.name,
      mikrotikProfileName: pkg.mikrotikProfileName,
      price: Number(pkg.price),
      speedLimit: pkg.speedLimit,
      pppLocalAddress: pkg.pppLocalAddress ?? '',
      isActive: pkg.isActive,
    });
    setModalOpen(true);
  };

  const onSubmit = async (values: PackageForm) => {
    setSaving(true);
    try {
      // `null` (not "") so the backend clears the column instead of storing an
      // empty string that RouterOS would reject as a local-address.
      const payload = { ...values, pppLocalAddress: values.pppLocalAddress || null };
      if (editing) {
        await packageApi.update(editing.id, payload);
        toast.success('Paket diperbarui — profil PPP sedang disinkronkan ke router');
      } else {
        await packageApi.create(payload);
        toast.success('Paket dibuat — profil PPP sedang dibuat di router');
      }
      setModalOpen(false);
      await load();
      await loadProfiles();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const onSync = async (pkg: Package) => {
    try {
      const res = await packageApi.sync(pkg.id);
      toast.success(res.data.message ?? 'Profil PPP sedang disinkronkan');
      await loadProfiles();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const onSyncAll = async () => {
    setSyncingAll(true);
    try {
      const res = await packageApi.syncAll();
      toast.success(res.data.message ?? 'Profil paket sedang disinkronkan');
      await load();
      await loadProfiles();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSyncingAll(false);
    }
  };

  const onDelete = async (pkg: Package) => {
    const ok = await confirm({
      title: 'Hapus paket internet?',
      description:
        `Paket "${pkg.name}" akan dihapus. Paket yang masih dipakai pelanggan tidak dapat dihapus. ` +
        `Profil PPP "${pkg.mikrotikProfileName}" ikut dihapus dari router bila tidak dipakai paket lain.`,
      confirmLabel: 'Ya, Hapus',
    });
    if (!ok) return;
    try {
      const res = await packageApi.remove(pkg.id);
      toast.success(res.data.message ?? 'Paket dihapus');
      await load();
      await loadProfiles();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <div>
      <PageHeader
        title="Paket Internet"
        subtitle="Setiap paket otomatis dibuatkan profil PPP di router (PPP > Profiles)"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onSyncAll} loading={syncingAll}>
              Sinkronkan Semua
            </Button>
            <Button onClick={openCreate}>+ Tambah Paket</Button>
          </div>
        }
      />

      {profiles && !profiles.sync && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <strong>Router belum bisa dibaca.</strong> {profiles.error ?? ''} Paket tetap bisa
          disimpan; profilnya akan dibuat saat router tersambung.
        </div>
      )}

      <PackageTable
        loading={loading}
        packages={packages}
        profiles={profiles}
        onEdit={openEdit}
        onDelete={onDelete}
        onSync={onSync}
      />

      <PackageModal
        open={modalOpen}
        editing={editing}
        saving={saving}
        profiles={profiles}
        onClose={() => setModalOpen(false)}
        onSubmit={handleSubmit(onSubmit)}
        register={register}
        errors={errors}
      />
    </div>
  );
}

interface PackageModalProps {
  open: boolean;
  editing: Package | null;
  saving: boolean;
  profiles: PppProfileBundle | null;
  onClose: () => void;
  onSubmit: () => void;
  register: UseFormRegister<PackageForm>;
  errors: FieldErrors<PackageForm>;
}

function PackageModal({
  open,
  editing,
  saving,
  profiles,
  onClose,
  onSubmit,
  register,
  errors,
}: PackageModalProps) {
  return (
    <Modal open={open} title={editing ? 'Edit Paket' : 'Tambah Paket'} onClose={onClose}>
      <form id="package-form" onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="label">Nama Paket</label>
          <input
            className="input"
            placeholder="Paket Home 20 Mbps"
            {...register('name', { required: 'Nama paket wajib diisi' })}
          />
          {errors.name && <p className="field-error">{errors.name.message}</p>}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Nama Profil MikroTik</label>
            <input
              className="input font-mono"
              placeholder="Home-20M"
              list="ppp-profile-options"
              {...register('mikrotikProfileName', { required: 'Nama profil wajib diisi' })}
            />
            {/* Names come straight from the router, so a typo cannot create a
                duplicate profile. Free text is still allowed on purpose: the
                profile may not exist yet and will be created on save. */}
            <datalist id="ppp-profile-options">
              {profiles?.profiles.map((profile) => (
                <option key={profile.id || profile.name} value={profile.name}>
                  {profile.rateLimit || 'tanpa limit'}
                </option>
              ))}
            </datalist>
            {errors.mikrotikProfileName && (
              <p className="field-error">{errors.mikrotikProfileName.message}</p>
            )}
            <p className="mt-1 text-xs text-slate-400">
              {profiles?.sync
                ? 'Pilih profil yang sudah ada, atau tulis nama baru — profil akan dibuat otomatis di router.'
                : 'Nama profil tidak dapat dibaca dari router. Profil akan dibuat otomatis saat router tersambung.'}
            </p>
          </div>
          <div>
            <label className="label">Limit Kecepatan</label>
            <input
              className="input"
              placeholder="20M/20M"
              {...register('speedLimit', {
                required: 'Limit kecepatan wajib diisi',
                pattern: {
                  value: /^\d+(\.\d+)?[kKmMgG]?(\/\d+(\.\d+)?[kKmMgG]?)?$/,
                  message: 'Gunakan format 20M/20M, 10M/2M, atau 512k',
                },
              })}
            />
            {errors.speedLimit && <p className="field-error">{errors.speedLimit.message}</p>}
          </div>
        </div>

        <div>
          <label className="label">Harga Bulanan (Rp)</label>
          <input
            type="number"
            min={0}
            className="input"
            {...register('price', {
              required: 'Harga wajib diisi',
              valueAsNumber: true,
              min: { value: 1, message: 'Harga harus lebih dari 0' },
            })}
          />
          {errors.price && <p className="field-error">{errors.price.message}</p>}
        </div>

        <div>
          <label className="label">
            Gateway PPP <span className="font-normal text-slate-400">(opsional)</span>
          </label>
          <input
            className="input font-mono"
            placeholder="10.10.20.1/24"
            {...register('pppLocalAddress', {
              pattern: {
                value: /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/,
                message: 'Format subnet harus seperti 10.10.20.1/24',
              },
            })}
          />
          {errors.pppLocalAddress && (
            <p className="field-error">{errors.pppLocalAddress.message}</p>
          )}
          <p className="mt-1 text-xs text-slate-400">
            Diisi ke kolom <span className="font-mono">Local Address</span> profil PPP. Kosongkan
            bila gateway diatur di IP Pool router.
          </p>
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="rounded border-slate-300" {...register('isActive')} />
          Paket aktif
        </label>
      </form>
      <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
        <Button variant="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button type="submit" form="package-form" loading={saving}>
          Simpan
        </Button>
      </div>
    </Modal>
  );
}

function PackageTable({
  loading,
  packages,
  profiles,
  onEdit,
  onDelete,
  onSync,
}: {
  loading: boolean;
  packages: Package[];
  profiles: PppProfileBundle | null;
  onEdit: (p: Package) => void;
  onDelete: (p: Package) => void;
  onSync: (p: Package) => void;
}) {
  if (loading) return <Spinner />;

  return (
    <div className="table-wrap">
      {packages.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">Belum ada paket internet.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Nama Paket</th>
              <th>Profil MikroTik</th>
              <th>Kecepatan</th>
              <th>Harga</th>
              <th>Pelanggan</th>
              <th>Status</th>
              <th>Profil di Router</th>
              <th className="text-right">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {packages.map((pkg) => {
              const state = profileState(pkg, profiles);
              const remote = profiles?.profiles.find((p) => p.name === pkg.mikrotikProfileName);
              return (
                <tr key={pkg.id}>
                  <td className="font-medium text-slate-900">{pkg.name}</td>
                  <td className="font-mono text-xs">
                    {pkg.mikrotikProfileName}
                    {pkg.pppLocalAddress && (
                      <div className="text-[11px] text-slate-400">{pkg.pppLocalAddress}</div>
                    )}
                  </td>
                  <td>{pkg.speedLimit}</td>
                  <td>{formatCurrency(pkg.price)}</td>
                  <td>{pkg._count?.customers ?? 0}</td>
                  <td>
                    <Badge status={pkg.isActive ? 'ACTIVE' : 'INACTIVE'}>
                      {pkg.isActive ? 'Aktif' : 'Nonaktif'}
                    </Badge>
                  </td>
                  <td>
                    <Badge status={PROFILE_STATUS[state].status}>{PROFILE_STATUS[state].label}</Badge>
                    {state === 'drifted' && remote && (
                      <div className="mt-1 text-[11px] text-slate-400">
                        Router: <span className="font-mono">{remote.rateLimit || '—'}</span>
                      </div>
                    )}
                  </td>
                  <td className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" onClick={() => onSync(pkg)}>
                        Sinkronkan
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => onEdit(pkg)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => onDelete(pkg)}>
                        Hapus
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
