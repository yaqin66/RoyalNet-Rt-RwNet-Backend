import { Router } from 'express';
import { getStats, getNetworkMap } from '../controllers/dashboard.controller';
import { getFiberMap } from '../controllers/fiberMap.controller';
import { getActivity } from '../controllers/activity.controller';
import { getMikrotikJobs } from '../controllers/job.controller';
import { requireAdmin } from '../middlewares/auth';
import { deprecated } from '../middlewares/deprecated';

const router = Router();

router.use(requireAdmin());

// Dashboard menu only. Every other menu owns its own prefix.
router.get('/stats', getStats);
router.get('/network-map', getNetworkMap);

// Bare /api/dashboard has no data of its own; list the endpoints that do so
// hitting the prefix directly with a valid token gives a useful hint instead
// of a bare 404.
router.get('/', (_req, res) => {
  res.json({
    success: true,
    message: 'Dashboard API — pilih salah satu endpoint di bawah ini',
    data: {
      endpoints: ['/api/dashboard/stats', '/api/dashboard/network-map'],
    },
  });
});

// ---------------------------------------------------------------------------
// Deprecated aliases — kept so older clients keep working.
// They intentionally reuse each controller's ORIGINAL handler so the response
// shape and query handling stay exactly as before.
// ---------------------------------------------------------------------------
router.get('/fiber-map', deprecated('/api/fiber-map'), getFiberMap);
router.get('/activity', deprecated('/api/activity'), getActivity);
router.get('/jobs', deprecated('/api/jobs'), getMikrotikJobs);

export default router;
