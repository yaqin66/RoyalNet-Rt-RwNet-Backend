import { Router } from 'express';
import { adminLogin, me, clientLogin, clientMe } from '../controllers/auth.controller';
import { listAdminsLegacy, createAdmin } from '../controllers/admin.controller';
import { requireAdmin, requireClient } from '../middlewares/auth';
import { deprecated } from '../middlewares/deprecated';
import { validate } from '../middlewares/validate';
import { adminLoginLimiter, clientLoginLimiter } from '../middlewares/rateLimit';
import { loginSchema, clientLoginSchema, createAdminSchema } from '../validators';

const router = Router();

// Admin dashboard auth
// Rate limited: without it, `/login` is an open door for credential stuffing.
router.post('/login', adminLoginLimiter, validate(loginSchema), adminLogin);
router.get('/me', requireAdmin(), me);

// Admin user management moved to its own menu endpoint (/api/admins).
// The routes below are kept as deprecated aliases so existing clients keep
// working; new code (and the frontend) must use /api/admins.
router.get('/admins', requireAdmin('SUPER_ADMIN'), deprecated('/api/admins'), listAdminsLegacy);
router.post(
  '/admins',
  requireAdmin('SUPER_ADMIN'),
  deprecated('/api/admins'),
  validate(createAdminSchema),
  createAdmin,
);

// Client portal auth
// Stricter limiter: the portal password is the customer's phone number.
router.post('/portal/login', clientLoginLimiter, validate(clientLoginSchema), clientLogin);
router.get('/portal/me', requireClient, clientMe);

export default router;
