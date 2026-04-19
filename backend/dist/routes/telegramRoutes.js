"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const telegramController_1 = __importDefault(require("../controllers/telegramController"));
const authMiddleware_1 = require("../middleware/authMiddleware");
const router = express_1.default.Router();
// All Telegram controls should be secured
router.use(authMiddleware_1.requireAuth);
router.get('/status', telegramController_1.default.getStatus);
router.post('/send-code', telegramController_1.default.sendCode);
router.post('/verify-code', telegramController_1.default.verifyCode);
router.post('/channels', telegramController_1.default.manageChannels);
exports.default = router;
