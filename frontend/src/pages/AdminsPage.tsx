import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { adminApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { AdminRole, AdminUser } from '../types';
import { PageHeader, Spinner } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { Badge } from '../components/Badge';
import { formatDate } from '../utils/format';
import { toast } from '../stores/toastStore';

interface AdminForm {
  name: string;
  email: string;
  password: string;
  role: AdminRole;
}

export function AdminsPage() {
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<AdminForm>({ defaultValues: { role: 'ADMIN' } });

  const load = async () => {
    try {
      const res = await adminApi.list();
      setAdmins(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const onSubmit = async (values: AdminForm) => {
    setSaving(true);
    try {
      await adminApi.create(values);
      toast.success('Admin berhasil ditambahkan');
      setModalOpen(false);
      reset({ name: '', email: '', password: '', role: 'ADMIN' });
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Manajemen Admin"
        subtitle="Kelola akun yang dapat mengakses dashboard"
        actions={<Button onClick={() => setModalOpen(true)}>+ Tambah Admin</Button>}
      />

      <div className="table-wrap">
        {loading ? (
          <Spinner />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Nama</th>
                <th>Email</th>
                <th>Role</th>
                <th>Dibuat</th>
              </tr>
            </thead>
            <tbody>
              {admins.map((admin) => (
                <tr key={admin.id}>
                  <td className="font-medium text-slate-900">{admin.name}</td>
                  <td className="text-xs">{admin.email}</td>
                  <td>
                    <Badge status={admin.role === 'SUPER_ADMIN' ? 'ACTIVE' : 'PENDING'}>
                      {admin.role}
                    </Badge>
                  </td>
                  <td className="text-xs">{admin.createdAt ? formatDate(admin.createdAt) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={modalOpen} title="Tambah Admin" onClose={() => setModalOpen(false)}>
        <form id="admin-form" onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div>
            <label className="label">Nama</label>
            <input className="input" {...register('name', { required: 'Nama wajib diisi' })} />
            {errors.name && <p className="field-error">{errors.name.message}</p>}
          </div>
          <div>
            <label className="label">Email</label>
            <input
              type="email"
              className="input"
              {...register('email', { required: 'Email wajib diisi' })}
            />
            {errors.email && <p className="field-error">{errors.email.message}</p>}
          </div>
          <div>
            <label className="label">Password</label>
            <input
              type="password"
              className="input"
              {...register('password', {
                required: 'Password wajib diisi',
                minLength: { value: 6, message: 'Minimal 6 karakter' },
              })}
            />
            {errors.password && <p className="field-error">{errors.password.message}</p>}
          </div>
          <div>
            <label className="label">Role</label>
            <select className="input" {...register('role')}>
              <option value="ADMIN">ADMIN</option>
              <option value="TECHNICIAN">TECHNICIAN</option>
              <option value="SUPER_ADMIN">SUPER_ADMIN</option>
            </select>
          </div>
        </form>
        <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
          <Button variant="secondary" onClick={() => setModalOpen(false)}>
            Batal
          </Button>
          <Button type="submit" form="admin-form" loading={saving}>
            Simpan
          </Button>
        </div>
      </Modal>
    </div>
  );
}
