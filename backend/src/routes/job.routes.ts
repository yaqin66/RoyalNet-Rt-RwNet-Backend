import { Router } from 'express';
import {
  listJobs,
  listJobsLegacy,
  getMikrotikJobs,
} from '../controllers/job.controller';
import { requireAdmin } from '../middlewares/auth';
import { deprecated } from '../middlewares/deprecated';
import { validate } from '../middlewares/validate';
import { jobListQuerySchema } from '../validators';

const router = Router();

router.use(requireAdmin());

// Standalone so the menu endpoints can be tested through their own URL.
// GET /api/jobs?status=QUEUED&jobType=CREATE_SECRET&limit=20&page=1
router.get('/', validate(jobListQuerySchema, 'query'), listJobs);

// ---------------------------------------------------------------------------
// Deprecated aliases (formerly served from /api/dashboard).
// They bypass the query validator because the old contract accepted no params,
// so an unsupported param must be ignored instead of rejected with 422.
// ---------------------------------------------------------------------------
router.get('/legacy', deprecated('/api/jobs'), listJobsLegacy);
router.get('/latest', deprecated('/api/jobs'), getMikrotikJobs);

export default router;
