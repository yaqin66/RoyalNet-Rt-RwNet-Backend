import { Router } from 'express';
import { listActivity, getActivity } from '../controllers/activity.controller';
import { requireAdmin } from '../middlewares/auth';
import { deprecated } from '../middlewares/deprecated';
import { validate } from '../middlewares/validate';
import { activityListQuerySchema } from '../validators';

const router = Router();

router.use(requireAdmin());

// GET /api/activity?action=LOGIN&entity=Customer&from=2026-01-01&limit=20
router.get('/', validate(activityListQuerySchema, 'query'), listActivity);

// Deprecated /api/dashboard/activity target: old contract, no query validation.
router.get('/latest', deprecated('/api/activity'), getActivity);

export default router;
