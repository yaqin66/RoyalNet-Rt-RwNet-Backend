import { Router } from 'express';
import { listAdmins, listAdminsLegacy, createAdmin } from '../controllers/admin.controller';
import { requireAdmin } from '../middlewares/auth';
import { deprecated } from '../middlewares/deprecated';
import { validate } from '../middlewares/validate';
import { adminListQuerySchema, createAdminSchema } from '../validators';

const router = Router();

// The whole "Manajemen Admin" menu is SUPER_ADMIN only.
router.use(requireAdmin('SUPER_ADMIN'));

// GET /api/admins?role=SUPER_ADMIN&isActive=true
router.get('/', validate(adminListQuerySchema, 'query'), listAdmins);
router.post('/', validate(createAdminSchema), createAdmin);

// Deprecated /api/auth/admins target: old contract, no query validation.
router.get('/legacy', deprecated('/api/admins'), listAdminsLegacy);

export default router;
