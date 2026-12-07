import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { authApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import { toast } from '../stores/toastStore';
import { Button } from '../components/Button';

interface LoginForm {
  email: string;
  password: string;
}

export function LoginPage() {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const [loading, setLoading] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginForm>({ defaultValues: { email: '', password: '' } });

  const onSubmit = async (values: LoginForm) => {
    setLoading(true);
    try {
      const res = await authApi.login(values);
      setSession(res.data.data.token, res.data.data.user);
      toast.success(`Selamat datang, ${res.data.data.user.name}`);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-800 to-brand-900 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-600 text-white">
            <svg className="h-7 w-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12.55a11 11 0 0114.08 0M1.42 9a16 16 0 0121.16 0M8.53 16.11a6 6 0 016.95 0M12 20h.01" />
            </svg>
          </div>
          <h1 className="text-xl font-semibold text-white">Sistem Billing Internet</h1>
          <p className="mt-1 text-sm text-slate-400">Masuk ke dashboard administrator</p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="card space-y-4">
          <div>
            <label className="label" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              type="email"
              className="input"
              placeholder="admin@isp.local"
              {...register('email', { required: 'Email wajib diisi' })}
            />
            {errors.email && <p className="field-error">{errors.email.message}</p>}
          </div>

          <div>
            <label className="label" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              type="password"
              className="input"
              placeholder="••••••••"
              {...register('password', { required: 'Password wajib diisi' })}
            />
            {errors.password && <p className="field-error">{errors.password.message}</p>}
          </div>

          <Button type="submit" loading={loading} className="w-full">
            Masuk
          </Button>

          <p className="text-center text-xs text-slate-500">
            Anda pelanggan?{' '}
            <Link to="/portal/login" className="font-medium text-brand-600 hover:underline">
              Masuk ke Portal Pelanggan
            </Link>
          </p>
        </form>

        <p className="mt-4 text-center text-xs text-slate-500">
          Default seed: <span className="font-mono text-slate-400">admin@isp.local / admin123</span>
        </p>
      </div>
    </div>
  );
}
