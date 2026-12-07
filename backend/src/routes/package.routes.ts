import { Router } from 'express';
import {
  listPackages,
  getPackage,
  createPackage,
  updatePackage,
  deletePackage,
  listRouterPppProfiles,
  syncPackage,
  syncAllPackages,
} from '../controllers/package.controller';
import { requireAdmin } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { packageSchema, packageUpdateSchema } from '../validators';

const router = Router();

router.use(requireAdmin());

// Fixed paths MUST be declared before `/:id`, otherwise Express matches
// "/sync" and "/ppp-profiles" as package ids.
router.get('/ppp-profiles', listRouterPppProfiles);
router.post('/sync', syncAllPackages);

router.get('/', listPackages);
router.get('/:id', getPackage);
router.post('/', validate(packageSchema), createPackage);
router.put('/:id', validate(packageUpdateSchema), updatePackage);
router.delete('/:id', deletePackage);

// Queues a PPP-profile reconciliation job; the router may answer long after
// this response (202 + status in the Antrean Router menu).
router.post('/:id/sync', syncPackage);

export default router;
