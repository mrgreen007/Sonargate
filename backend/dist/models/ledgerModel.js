"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const db_1 = __importDefault(require("./db"));
const ledgerModel = {
    createPendingJob: (id, sourceType, sourceReference, originalFilename) => {
        const stmt = db_1.default.prepare(`
      INSERT INTO ledger (id, source_type, source_reference, original_filename, status) 
      VALUES (?, ?, ?, ?, 'PENDING')
    `);
        stmt.run(id, sourceType, sourceReference, originalFilename);
        return id;
    },
    updateJobStatus: (id, status, finalPath = null, errorReason = null) => {
        const stmt = db_1.default.prepare(`
      UPDATE ledger SET status = ?, final_path = ?, error_reason = ? WHERE id = ?
    `);
        stmt.run(status, finalPath, errorReason, id);
    },
    getRecentJobs: (limit = 100) => {
        return db_1.default.prepare('SELECT * FROM ledger ORDER BY created_at DESC LIMIT ?').all(limit);
    },
    getPendingJobs: () => {
        return db_1.default.prepare("SELECT * FROM ledger WHERE status = 'PENDING'").all();
    },
    checkExistsByReference: (sourceReference) => {
        const row = db_1.default.prepare('SELECT id, status, final_path FROM ledger WHERE source_reference = ?').get(sourceReference);
        return row;
    },
    deleteJob: (id) => {
        const stmt = db_1.default.prepare('DELETE FROM ledger WHERE id = ?');
        stmt.run(id);
    }
};
exports.default = ledgerModel;
