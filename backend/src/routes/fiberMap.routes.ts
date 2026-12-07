import { Router } from 'express';
import { getFiberMap } from '../controllers/fiberMap.controller';
import { requireAdmin } from '../middlewares/auth';

const router = Router();

router.use(requireAdmin());

// GET /api/fiber-map — geographic map data for the "Peta Jaringan" menu.
router.get('/', getFiberMap);

export default router;
