import express from 'express';
import flacapiController from '../controllers/flacapiController';
import { requireAuth } from '../middleware/authMiddleware';

const router = express.Router();

router.use(requireAuth);

router.get('/health', flacapiController.health);
router.post('/search', flacapiController.search);
router.post('/download', flacapiController.download);
router.get('/progress', flacapiController.progress);

export default router;
