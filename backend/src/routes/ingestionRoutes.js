const express = require('express');
const ingestionController = require('../controllers/ingestionController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);

// Trigger local ingestion
router.post('/local', ingestionController.uploadMiddleware, ingestionController.handleLocalUpload);

// View ledger
router.get('/ledger', ingestionController.getLedger);

module.exports = router;
