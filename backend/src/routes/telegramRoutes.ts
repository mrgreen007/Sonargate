import express from 'express';
import telegramController from '../controllers/telegramController';
import { requireAuth } from '../middleware/authMiddleware';

const router = express.Router();

// All Telegram controls should be secured
router.use(requireAuth);

router.get('/status', telegramController.getStatus);
router.post('/send-code', telegramController.sendCode);
router.post('/verify-code', telegramController.verifyCode);
router.post('/channels', telegramController.manageChannels);

export default router;
