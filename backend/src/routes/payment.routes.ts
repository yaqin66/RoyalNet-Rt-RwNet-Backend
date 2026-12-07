import { Router } from 'express';
import { midtransCallback } from '../controllers/webhook.controller';

const router = Router();

/**
 * Midtrans server-to-server notification endpoint.
 * Configure this URL in Midtrans dashboard:
 *   https://<your-domain>/api/payment/callback
 */
router.post('/callback', midtransCallback);

export default router;
