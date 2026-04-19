"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const ingestionController_1 = __importDefault(require("../controllers/ingestionController"));
const authMiddleware_1 = require("../middleware/authMiddleware");
const router = express_1.default.Router();
router.use(authMiddleware_1.requireAuth);
// Trigger local ingestion
router.post('/local', ingestionController_1.default.uploadMiddleware, ingestionController_1.default.handleLocalUpload);
// View ledger
router.get('/ledger', ingestionController_1.default.getLedger);
// Tag Editing
router.get('/:id/tags', ingestionController_1.default.getTags);
router.put('/:id/tags', ingestionController_1.default.updateTags);
// Delete ledger entry + associated files
router.delete('/ledger/:id', ingestionController_1.default.deleteLedgerEntry);
exports.default = router;
