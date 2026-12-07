import { Router } from 'express';
import {
  listTransactions,
  getTransaction,
  generateInvoices,
  runAutoBilling,
  manualPayment,
  deleteTransaction,
} from '../controllers/transaction.controller';
import { requireAdmin } from '../middlewares/auth';
import { deprecated } from '../middlewares/deprecated';
import { validate } from '../middlewares/validate';
import { generateInvoicesSchema, manualPaymentSchema } from '../validators';

const router = Router();

router.use(requireAdmin());

// Deprecated alias of the menu endpoint /api/invoices.
router.use(deprecated('/api/invoices'));

router.get('/', listTransactions);
router.get('/:id', getTransaction);
router.post('/generate', validate(generateInvoicesSchema), generateInvoices);
router.post('/generate-auto', runAutoBilling);
router.post('/:id/manual-payment', validate(manualPaymentSchema), manualPayment);
router.delete('/:id', deleteTransaction);

export default router;
