import express from 'express';
import ingestionController from '../controllers/ingestionController';
import { requireAuth } from '../middleware/authMiddleware';

const router = express.Router();

router.use(requireAuth);

// Trigger local ingestion
router.post('/local', ingestionController.uploadMiddleware, ingestionController.handleLocalUpload);

// View ledger
router.get('/ledger', ingestionController.getLedger);

// Tag Editing
router.get('/:id/tags', ingestionController.getTags);
router.put('/:id/tags', ingestionController.updateTags);

export default router;
