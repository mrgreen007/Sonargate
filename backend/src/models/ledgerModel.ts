import db from './db';

const ledgerModel = {
  createPendingJob: (id: string, sourceType: string, sourceReference: string, originalFilename: string) => {
    const stmt = db.prepare(`
      INSERT INTO ledger (id, source_type, source_reference, original_filename, status) 
      VALUES (?, ?, ?, ?, 'PENDING')
    `);
    stmt.run(id, sourceType, sourceReference, originalFilename);
    return id;
  },

  updateJobStatus: (id: string, status: string, finalPath: string | null = null, errorReason: string | null = null) => {
    const stmt = db.prepare(`
      UPDATE ledger SET status = ?, final_path = ?, error_reason = ? WHERE id = ?
    `);
    stmt.run(status, finalPath, errorReason, id);
  },

  getRecentJobs: (limit: number = 100) => {
    return db.prepare('SELECT * FROM ledger ORDER BY created_at DESC LIMIT ?').all(limit);
  },

  getPendingJobs: (): any[] => {
    return db.prepare("SELECT * FROM ledger WHERE status = 'PENDING'").all();
  },

  checkExistsByReference: (sourceReference: string): any => {
    const row = db.prepare('SELECT id, status, final_path FROM ledger WHERE source_reference = ?').get(sourceReference);
    return row;
  },

  deleteJob: (id: string) => {
    const stmt = db.prepare('DELETE FROM ledger WHERE id = ?');
    stmt.run(id);
  }
};

export default ledgerModel;
