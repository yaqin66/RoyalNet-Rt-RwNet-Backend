import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { portalApi } from '../../services/portalApi';
import { getErrorMessage } from '../../services/api';
import { usePortalStore } from '../../stores/portalStore';
import { toast } from '../../stores/toastStore';
import { Button } from '../../components/Button';
import type { PortalCustomer } from '../../types';

interface PortalLoginForm {
  pppoeUsername: string;
  phoneNumber: string;
}

export function PortalLoginPage() {
  const navigate = useNavigate();
  const setSession = usePortalStore((s) => s.setSession);
  const [loading, setLoading] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<PortalLoginForm>();

  const onSubmit = async (values: PortalLoginForm) => {
    setLoading(true);
    try {
      const res = await portalApi.login(values);
      const { token, customer } = res.data.data;

      const portalCustomer: PortalCustomer = {
        name: customer.name,
        pppoeUsername: customer.pppoeUsername,
        status: customer.status as PortalCustomer['status'],
        dueDate: 0,
        address: '',
        odpName: '',
        odpPort: 0,
        opticalPower: '',
        package: { name: customer.packageName, price: 0, speedLimit: '' },
      };

      setSession(token, portalCustomer);
      toast.success(`Selamat datang, ${customer.name}`);
      navigate('/portal', { replace: true });
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-gradient-to-b from-brand-700 to-slate-900 p-5">
      <div className="mx-auto w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 text-white backdrop-blur">
            <svg className="h-7 w-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12.55a11 11 0 0114.08 0M1.42 9a16 16 0 0121.16 0M8.53 16.11a6 6 0 016.95 0M12 20h.01" />
            </svg>
          </div>
          <h1 className="text-lg font-semibold text-white">Portal Pelanggan</h1>
          <p className="mt-1 text-sm text-blue-100">Cek tagihan & bayar online</p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="card space-y-4">
          <div>
            <label className="label">Username PPPoE</label>
            <input
              className="input"
              placeholder="budi.home"
              autoCapitalize="none"
              {...register('pppoeUsername', { required: 'Username wajib diisi' })}
            />
            {errors.pppoeUsername && <p className="field-error">{errors.pppoeUsername.message}</p>}
          </div>

          <div>
            <label className="label">Nomor Telepon terdaftar</label>
            <input
              className="input"
              placeholder="081234567890"
              inputMode="numeric"
              {...register('phoneNumber', { required: 'Nomor telepon wajib diisi' })}
            />
            {errors.phoneNumber && <p className="field-error">{errors.phoneNumber.message}</p>}
          </div>

          <Button type="submit" loading={loading} className="w-full">
            Masuk
          </Button>

          <p className="text-center text-xs text-slate-500">
            Password portal Anda adalah nomor telepon yang terdaftar.
          </p>
        </form>

        <p className="mt-5 text-center text-xs text-blue-100">
          <a href="/login" className="hover:underline">
            Login Admin
          </a>
        </p>
      </div>
    </div>
  );
}
