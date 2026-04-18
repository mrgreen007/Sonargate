const express = require('express');
const settingsController = require('../controllers/settingsController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth); // Protect all setting routes

router.get('/', settingsController.getSettings);
router.post('/', settingsController.updateSettings);

module.exports = router;
