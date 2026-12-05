import express from 'express';
import flacapiController from '../controllers/flacapiController';
import { requireAuth } from '../middleware/authMiddleware';

const router = express.Router();

router.use(requireAuth);

router.get('/health', flacapiController.health);
router.post('/search', flacapiController.search);
router.post('/catalog/availability', flacapiController.checkAvailability);
router.post('/catalog/resolve-url', flacapiController.resolveUrl);
router.post('/download', flacapiController.download);
router.get('/progress', flacapiController.progress);
router.get('/auth/callback', flacapiController.authCallback);
router.post('/auth/callback', flacapiController.authCallback);

export default router;
