"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const settingsController_1 = __importDefault(require("../controllers/settingsController"));
const authMiddleware_1 = require("../middleware/authMiddleware");
const router = express_1.default.Router();
router.use(authMiddleware_1.requireAuth); // Protect all setting routes
router.get('/', settingsController_1.default.getSettings);
router.post('/', settingsController_1.default.updateSettings);
exports.default = router;
