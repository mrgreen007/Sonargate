"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const authController_1 = __importDefault(require("../controllers/authController"));
const authMiddleware_1 = require("../middleware/authMiddleware");
const router = express_1.default.Router();
// Public routes
router.get('/status', authController_1.default.getSystemStatus); // Used to check first-run
router.post('/setup', authController_1.default.setupAdmin); // Disable internally if admin exists
router.post('/login', authController_1.default.login);
router.post('/logout', authController_1.default.logout);
// Protected routes
router.get('/me', authMiddleware_1.requireAuth, authController_1.default.me);
exports.default = router;
