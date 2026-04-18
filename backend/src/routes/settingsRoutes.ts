import express from 'express';
import settingsController from '../controllers/settingsController';
import { requireAuth } from '../middleware/authMiddleware';

const router = express.Router();

router.use(requireAuth); // Protect all setting routes

router.get('/', settingsController.getSettings);
router.post('/', settingsController.updateSettings);

export default router;
