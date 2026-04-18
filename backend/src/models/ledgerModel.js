const db = require('./db');

const ledgerModel = {
  createPendingJob: (id, sourceType, sourceReference, originalFilename) => {
    const stmt = db.prepare(`
      INSERT INTO ledger (id, source_type, source_reference, original_filename, status) 
      VALUES (?, ?, ?, ?, 'PENDING')
    `);
    stmt.run(id, sourceType, sourceReference, originalFilename);
    return id;
  },

  updateJobStatus: (id, status, finalPath = null, errorReason = null) => {
    const stmt = db.prepare(`
      UPDATE ledger SET status = ?, final_path = ?, error_reason = ? WHERE id = ?
    `);
    stmt.run(status, finalPath, errorReason, id);
  },

  getRecentJobs: (limit = 100) => {
    return db.prepare('SELECT * FROM ledger ORDER BY created_at DESC LIMIT ?').all(limit);
  },

  checkExistsByReference: (sourceReference) => {
    const row = db.prepare('SELECT id, status FROM ledger WHERE source_reference = ?').get(sourceReference);
    return row;
  }
};

module.exports = ledgerModel;
