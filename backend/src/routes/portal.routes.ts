import { Router } from 'express';
import { myInvoices, mySummary, createPayment } from '../controllers/portal.controller';
import { requireClient } from '../middlewares/auth';

const router = Router();

router.use(requireClient);

router.get('/summary', mySummary);
router.get('/invoices', myInvoices);
router.post('/pay', createPayment);

export default router;
