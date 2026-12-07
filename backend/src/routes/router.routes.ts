import { Router } from 'express';
import {
  listRouters,
  getRouter,
  createRouter,
  updateRouter,
  deleteRouter,
  testRouter,
  listRouterPppProfiles,
} from '../controllers/router.controller';
import { requireAdmin } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { routerSchema, routerUpdateSchema } from '../validators';

const router = Router();

router.use(requireAdmin());

router.get('/', listRouters);
router.get('/:id', getRouter);
router.get('/:id/ping', testRouter);
router.get('/:id/ppp-profiles', listRouterPppProfiles);
router.post('/', validate(routerSchema), createRouter);
router.put('/:id', validate(routerUpdateSchema), updateRouter);
router.delete('/:id', deleteRouter);

export default router;
