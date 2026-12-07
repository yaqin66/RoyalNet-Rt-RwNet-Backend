import { Router } from 'express';
import {
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  isolateCustomer,
  activateCustomer,
} from '../controllers/customer.controller';
import { requireAdmin } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import {
  customerSchema,
  customerUpdateSchema,
  customerMutationQuerySchema,
  customerDeleteQuerySchema,
} from '../validators';

const router = Router();

router.use(requireAdmin());

// `?syncRouter=false` on the mutating routes keeps the change DB-only so the
// Pelanggan menu can be tested without enqueuing MikroTik jobs (which would
// otherwise pollute the "Antrean Router" menu).
// `?mode=soft|hard` on DELETE selects deactivate-vs-delete explicitly.
router.get('/', listCustomers);
router.get('/:id', getCustomer);
router.post('/', validate(customerMutationQuerySchema, 'query'), validate(customerSchema), createCustomer);
router.put('/:id', validate(customerUpdateSchema), updateCustomer);
router.delete('/:id', validate(customerDeleteQuerySchema, 'query'), deleteCustomer);
router.post('/:id/isolate', validate(customerMutationQuerySchema, 'query'), isolateCustomer);
router.post('/:id/activate', validate(customerMutationQuerySchema, 'query'), activateCustomer);

export default router;
