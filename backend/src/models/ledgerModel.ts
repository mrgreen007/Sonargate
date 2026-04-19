import db from './db';

const ledgerModel = {
  createPendingJob: (id: string, sourceType: string, sourceReference: string, originalFilename: string, sourceChannel: string | null = null, contentHash: string | null = null) => {
    const stmt = db.prepare(`
      INSERT INTO ledger (id, source_type, source_reference, original_filename, source_channel, content_hash, status) 
      VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
    `);
    stmt.run(id, sourceType, sourceReference, originalFilename, sourceChannel, contentHash);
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

  checkExistsByHash: (contentHash: string): any => {
    const row = db.prepare('SELECT id, status, final_path FROM ledger WHERE content_hash = ?').get(contentHash);
    return row;
  },

  deleteJob: (id: string) => {
    const stmt = db.prepare('DELETE FROM ledger WHERE id = ?');
    stmt.run(id);
  },

  getCompletedCountForChannel: (channelId: string): number => {
    const row = db.prepare(`
      SELECT COUNT(*) as count 
      FROM ledger 
      WHERE source_channel = ? AND status = 'COMPLETED'
    `).get(channelId) as any;
    return row.count;
  },

  getCompletedJobsForChannel: (channelId: string): any[] => {
    return db.prepare(`
      SELECT id, final_path FROM ledger 
      WHERE source_channel = ? AND status = 'COMPLETED'
    `).all(channelId) as any[];
  },

  getMissingJobsForChannel: (channelId: string): any[] => {
    return db.prepare(`
      SELECT id FROM ledger 
      WHERE source_channel = ? AND status = 'MISSING'
    `).all(channelId) as any[];
  }
};

export default ledgerModel;
