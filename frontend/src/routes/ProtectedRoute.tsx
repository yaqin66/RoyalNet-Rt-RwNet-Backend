import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';

/**
 * Full-screen loader shown for the brief moment before the persisted auth
 * state is rehydrated. Without this gate a hard refresh would redirect an
 * authenticated user to /login because `isAuthenticated` starts as false.
 */
function AuthLoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100">
      <span className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
    </div>
  );
}

export function ProtectedRoute() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const hydrated = useAuthStore((s) => s.hydrated);
  const location = useLocation();

  // Wait for localStorage rehydration before deciding to redirect.
  if (!hydrated) return <AuthLoadingScreen />;

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  return <Outlet />;
}
