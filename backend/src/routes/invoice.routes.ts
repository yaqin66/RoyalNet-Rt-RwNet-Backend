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
import { validate } from '../middlewares/validate';
import { generateInvoicesSchema, manualPaymentSchema } from '../validators';

/**
 * /api/invoices — the endpoint for the "Tagihan & Pembayaran" menu.
 *
 * `invoice` is the domain term used by the UI, while the database/controller
 * still speaks `transaction`. This router is the menu-facing surface; the old
 * /api/transactions prefix stays available as a deprecated alias.
 */
const router = Router();

router.use(requireAdmin());

router.get('/', listTransactions);
router.get('/:id', getTransaction);
router.post('/generate', validate(generateInvoicesSchema), generateInvoices);
router.post('/generate-auto', runAutoBilling);
router.post('/:id/manual-payment', validate(manualPaymentSchema), manualPayment);
router.delete('/:id', deleteTransaction);

export default router;
