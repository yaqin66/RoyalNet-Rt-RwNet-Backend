import { Router } from 'express';
import {
  listFiberRoutes,
  getFiberRoute,
  createFiberRoute,
  updateFiberRoute,
  deleteFiberRoute,
} from '../controllers/fiberRoute.controller';
import { requireAdmin } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { fiberRouteSchema, fiberRouteUpdateSchema } from '../validators';

const router = Router();

router.use(requireAdmin());

router.get('/', listFiberRoutes);
router.get('/:id', getFiberRoute);
router.post('/', validate(fiberRouteSchema), createFiberRoute);
router.put('/:id', validate(fiberRouteUpdateSchema), updateFiberRoute);
router.delete('/:id', deleteFiberRoute);

export default router;
