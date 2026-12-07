import { Navigate, Outlet } from 'react-router-dom';
import { usePortalStore } from '../stores/portalStore';

export function ClientProtectedRoute() {
  const isAuthenticated = usePortalStore((s) => s.isAuthenticated);
  const hydrated = usePortalStore((s) => s.hydrated);

  // Wait for localStorage rehydration before deciding to redirect, otherwise a
  // refresh of /portal would bounce a logged-in customer to /portal/login.
  if (!hydrated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/portal/login" replace />;
  }

  return <Outlet />;
}
