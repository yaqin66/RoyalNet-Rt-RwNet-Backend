import { Router } from 'express';
import {
  listFiberOdps,
  getFiberOdp,
  createFiberOdp,
  updateFiberOdp,
  deleteFiberOdp,
} from '../controllers/fiberOdp.controller';
import { requireAdmin } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { fiberOdpSchema, fiberOdpUpdateSchema } from '../validators';

const router = Router();

router.use(requireAdmin());

router.get('/', listFiberOdps);
router.get('/:id', getFiberOdp);
router.post('/', validate(fiberOdpSchema), createFiberOdp);
router.put('/:id', validate(fiberOdpUpdateSchema), updateFiberOdp);
router.delete('/:id', deleteFiberOdp);

export default router;
