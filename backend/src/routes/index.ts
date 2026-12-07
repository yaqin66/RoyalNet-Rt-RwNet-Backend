import { Router } from 'express';
import type { Request, Response } from 'express';
import authRoutes from './auth.routes';
import adminRoutes from './admin.routes';
import dashboardRoutes from './dashboard.routes';
import packageRoutes from './package.routes';
import routerRoutes from './router.routes';
import customerRoutes from './customer.routes';
import fiberRouteRoutes from './fiberRoute.routes';
import fiberOdpRoutes from './fiberOdp.routes';
import fiberMapRoutes from './fiberMap.routes';
import transactionRoutes from './transaction.routes';
import invoiceRoutes from './invoice.routes';
import jobRoutes from './job.routes';
import activityRoutes from './activity.routes';
import portalRoutes from './portal.routes';
import paymentRoutes from './payment.routes';
import { webhookLimiter } from '../middlewares/rateLimit';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';

const router = Router();

/**
 * GET /api/health — liveness + readiness probe.
 *
 * The old handler always answered 200, so an uptime monitor could never tell
 * "the process is up" from "the process can actually serve requests". This one
 * pings the two hard dependencies and returns 503 when either is down, which is
 * what load balancers, PM2 health checks and uptime monitors expect.
 *
 * `?shallow=true` skips the dependency checks and only proves the event loop is
 * responsive — useful when Redis is intentionally offline in development.
 */
router.get('/health', async (req: Request, res: Response) => {
  const shallow = req.query.shallow === 'true' || req.query.shallow === '1';
  const checks: Record<string, { ok: boolean; detail?: string }> = {};

  if (shallow) {
    checks.api = { ok: true };
  } else {
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.database = { ok: true };
    } catch (err) {
      checks.database = { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }

    checks.redis = { ok: redis.status === 'ready', detail: redis.status };
  }

  const healthy = Object.values(checks).every((c) => c.ok);

  res.status(healthy ? 200 : 503).json({
    success: healthy,
    message: healthy ? 'ISP Billing API is running' : 'Sebagian dependensi tidak siap',
    checks,
    timestamp: new Date(),
  });
});

// One prefix per sidebar menu — see backend/README.md for the full table.
router.use('/auth', authRoutes); //           Login / sesi
router.use('/admins', adminRoutes); //        Menu "Manajemen Admin"
router.use('/dashboard', dashboardRoutes); // Menu "Dashboard"
router.use('/customers', customerRoutes); //  Menu "Pelanggan"
router.use('/packages', packageRoutes); //    Menu "Paket Internet"
router.use('/invoices', invoiceRoutes); //    Menu "Tagihan & Pembayaran"
router.use('/transactions', transactionRoutes); // deprecated alias of /invoices
router.use('/routers', routerRoutes); //      Menu "Router MikroTik"
router.use('/fiber-map', fiberMapRoutes); //  Menu "Peta Jaringan (Maps)"
router.use('/fiber-routes', fiberRouteRoutes); // fiber route geometry
router.use('/fiber-odps', fiberOdpRoutes); //     fiber ODP master data
router.use('/jobs', jobRoutes); //            Menu "Antrean Router"
router.use('/activity', activityRoutes); //    Menu "Log Aktivitas"
router.use('/portal', portalRoutes); //       Client portal
// Midtrans webhook: flood guard only — authenticity comes from the SHA-512
// signature check inside the controller.
router.use('/payment', webhookLimiter, paymentRoutes);

export default router;
