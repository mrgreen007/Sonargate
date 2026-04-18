const express = require('express');
const authController = require('../controllers/authController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

// Public routes
router.get('/status', authController.getSystemStatus); // Used to check first-run
router.post('/setup', authController.setupAdmin);      // Disable internally if admin exists
router.post('/login', authController.login);
router.post('/logout', authController.logout);

// Protected routes
router.get('/me', requireAuth, authController.me);

module.exports = router;
