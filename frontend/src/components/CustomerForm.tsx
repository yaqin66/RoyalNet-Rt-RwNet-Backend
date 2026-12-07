import type { UseFormReturn } from 'react-hook-form';
import type { Customer, MikrotikRouter, Package } from '../types';
import { Button } from './Button';

interface CustomerFormProps {
  form: UseFormReturn<Record<string, unknown>>;
  editing: Customer | null;
  packages: Package[];
  routers: MikrotikRouter[];
  saving: boolean;
  onCancel: () => void;
  onSubmit: (values: Record<string, unknown>) => void | Promise<void>;
}

/**
 * Customer create/edit form. Validated with react-hook-form; the backend
 * re-validates everything with Zod and provisions the PPPoE secret via BullMQ.
 */
export function CustomerForm({
  form,
  editing,
  packages,
  routers,
  saving,
  onCancel,
  onSubmit,
}: CustomerFormProps) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = form;

  return (
    <form id="customer-form" onSubmit={handleSubmit(onSubmit)} className="space-y-5">
      <section>
        <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Data Diri
        </h4>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Nama Lengkap</label>
            <input className="input" {...register('name', { required: 'Nama wajib diisi' })} />
            {errors.name && <p className="field-error">{String(errors.name.message)}</p>}
          </div>
          <div>
            <label className="label">Nomor Telepon / WhatsApp</label>
            <input
              className="input"
              placeholder="081234567890"
              {...register('phoneNumber', { required: 'Nomor telepon wajib diisi' })}
            />
            {errors.phoneNumber && (
              <p className="field-error">{String(errors.phoneNumber.message)}</p>
            )}
          </div>
          <div className="sm:col-span-2">
            <label className="label">Alamat Pemasangan</label>
            <textarea
              rows={2}
              className="input"
              {...register('address', { required: 'Alamat wajib diisi' })}
            />
            {errors.address && <p className="field-error">{String(errors.address.message)}</p>}
          </div>
        </div>
      </section>

      <NetworkSection register={register} errors={errors} />
      <AccountSection
        register={register}
        errors={errors}
        editing={editing}
        packages={packages}
        routers={routers}
      />

      <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Batal
        </Button>
        <Button type="submit" loading={saving}>
          {editing ? 'Simpan Perubahan' : 'Simpan & Provisioning'}
        </Button>
      </div>
    </form>
  );
}

type FormRegister = UseFormReturn<Record<string, unknown>>['register'];
type FormErrors = UseFormReturn<Record<string, unknown>>['formState']['errors'];

function NetworkSection({
  register,
  errors,
}: {
  register: FormRegister;
  errors: FormErrors;
}) {
  return (
    <section>
      <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Jaringan &amp; ODP
      </h4>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label className="label">Nama ODP</label>
          <input
            className="input"
            placeholder="ODP-ANGGREK-04"
            {...register('odpName', { required: 'Nama ODP wajib diisi' })}
          />
          {errors.odpName && <p className="field-error">{String(errors.odpName.message)}</p>}
        </div>
        <div>
          <label className="label">Port ODP</label>
          <input
            type="number"
            min={1}
            className="input"
            {...register('odpPort', { required: 'Port ODP wajib diisi', min: 1 })}
          />
          {errors.odpPort && <p className="field-error">{String(errors.odpPort.message)}</p>}
        </div>
        <div>
          <label className="label">Redaman Optik</label>
          <input
            className="input"
            placeholder="-19 dBm"
            {...register('opticalPower', { required: 'Redaman optik wajib diisi' })}
          />
          {errors.opticalPower && (
            <p className="field-error">{String(errors.opticalPower.message)}</p>
          )}
        </div>
      </div>
    </section>
  );
}

function AccountSection({
  register,
  errors,
  editing,
  packages,
  routers,
}: {
  register: FormRegister;
  errors: FormErrors;
  editing: Customer | null;
  packages: Package[];
  routers: MikrotikRouter[];
}) {
  return (
    <section>
      <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Akun PPPoE &amp; Paket
      </h4>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Username PPPoE</label>
          <input
            className="input font-mono"
            placeholder="budi.home"
            disabled={Boolean(editing)}
            {...register('pppoeUsername', {
              required: 'Username PPPoE wajib diisi',
              minLength: { value: 3, message: 'Minimal 3 karakter' },
            })}
          />
          {errors.pppoeUsername && (
            <p className="field-error">{String(errors.pppoeUsername.message)}</p>
          )}
        </div>
        <div>
          <label className="label">Password PPPoE</label>
          <input
            type="text"
            className="input font-mono"
            placeholder={editing ? 'Kosongkan bila tidak diubah' : '••••••'}
            {...register('pppoePassword', {
              required: editing ? false : 'Password PPPoE wajib diisi',
              minLength: { value: 4, message: 'Minimal 4 karakter' },
            })}
          />
          {errors.pppoePassword && (
            <p className="field-error">{String(errors.pppoePassword.message)}</p>
          )}
        </div>

        <div>
          <label className="label">Paket Internet</label>
          <select className="input" {...register('packageId', { required: 'Paket wajib dipilih' })}>
            <option value="">Pilih paket...</option>
            {packages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.speedLimit})
              </option>
            ))}
          </select>
          {errors.packageId && <p className="field-error">{String(errors.packageId.message)}</p>}
        </div>

        <div>
          <label className="label">Router MikroTik</label>
          <select className="input" {...register('routerId')}>
            <option value="">Router default</option>
            {routers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.ipAddress})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="label">Status</label>
          <select className="input" {...register('status')}>
            <option value="ACTIVE">Aktif</option>
            <option value="ISOLATED">Terisolir</option>
            <option value="INACTIVE">Nonaktif</option>
          </select>
        </div>

        <div>
          <label className="label">Tanggal Jatuh Tempo (1-28)</label>
          <input
            type="number"
            min={1}
            max={28}
            className="input"
            {...register('dueDate', { min: 1, max: 28 })}
          />
          {errors.dueDate && <p className="field-error">{String(errors.dueDate.message)}</p>}
        </div>
      </div>
    </section>
  );
}
