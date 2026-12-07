import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from './layouts/AdminLayout';
import { ProtectedRoute } from './routes/ProtectedRoute';
import { ClientProtectedRoute } from './routes/ClientProtectedRoute';
import { ToastContainer } from './components/Toast';
import { ConfirmDialog } from './components/ConfirmDialog';

import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { CustomersPage } from './pages/CustomersPage';
import { PackagesPage } from './pages/PackagesPage';
import { InvoicesPage } from './pages/InvoicesPage';
import { RoutersPage } from './pages/RoutersPage';
import { FiberMapPage } from './pages/FiberMapPage';
import { ActivityPage } from './pages/ActivityPage';
import { JobsPage } from './pages/JobsPage';
import { AdminsPage } from './pages/AdminsPage';
import { NotFoundPage } from './pages/NotFoundPage';

import { PortalLoginPage } from './pages/portal/PortalLoginPage';
import { PortalHomePage } from './pages/portal/PortalHomePage';

export default function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/login" element={<LoginPage />} />

        {/* Admin dashboard (protected) */}
        <Route element={<ProtectedRoute />}>
          <Route element={<AdminLayout />}>
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/customers" element={<CustomersPage />} />
            <Route path="/packages" element={<PackagesPage />} />
            <Route path="/invoices" element={<InvoicesPage />} />
            <Route path="/routers" element={<RoutersPage />} />
            <Route path="/fiber-map" element={<FiberMapPage />} />
            <Route path="/jobs" element={<JobsPage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/admins" element={<AdminsPage />} />
          </Route>
        </Route>

        {/* Client portal (mobile friendly) */}
        <Route path="/portal/login" element={<PortalLoginPage />} />
        <Route element={<ClientProtectedRoute />}>
          <Route path="/portal" element={<PortalHomePage />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>

      <ToastContainer />
      <ConfirmDialog />
    </>
  );
}
