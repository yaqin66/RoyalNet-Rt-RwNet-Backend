import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-100 p-6 text-center">
      <p className="text-5xl font-bold text-brand-600">404</p>
      <h1 className="text-lg font-semibold text-slate-800">Halaman tidak ditemukan</h1>
      <p className="max-w-sm text-sm text-slate-500">
        Halaman yang Anda cari tidak tersedia atau sudah dipindahkan.
      </p>
      <Link to="/dashboard" className="btn btn-primary mt-2">
        Kembali ke Dashboard
      </Link>
    </div>
  );
}
