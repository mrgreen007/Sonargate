import db from './db';
import path from 'path';
import fs from 'fs';

const ledgerModel = {
  createPendingJob: (id: string, sourceType: string, sourceReference: string, originalFilename: string, sourceChannel: string | null = null, contentHash: string | null = null, fileSize: number | null = null) => {
    const stmt = db.prepare(`
      INSERT INTO ledger (id, source_type, source_reference, original_filename, source_channel, content_hash, status, file_size) 
      VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
    `);
    
    // Ensure we don't pass undefined or NaN to better-sqlite3
    const safeFileSize = (typeof fileSize === 'number' && !isNaN(fileSize)) ? fileSize : null;
    
    stmt.run(id, sourceType, sourceReference, originalFilename, sourceChannel, contentHash, safeFileSize);
    return id;
  },

  updateJobStatus: (id: string, status: string, finalPath: string | null = null, errorReason: string | null = null) => {
    const stmt = db.prepare(`
      UPDATE ledger SET status = ?, final_path = ?, error_reason = ? WHERE id = ?
    `);
    stmt.run(status, finalPath, errorReason, id);
  },

  updateJobWithHash: (id: string, contentHash: string, status: string = 'PENDING') => {
    const stmt = db.prepare(`
      UPDATE ledger SET content_hash = ?, status = ? WHERE id = ?
    `);
    stmt.run(contentHash, status, id);
  },

  getRecentJobs: (limit: number = 100) => {
    return db.prepare('SELECT * FROM ledger ORDER BY created_at DESC LIMIT ?').all(limit);
  },

  getJobById: (id: string) => {
    return db.prepare('SELECT * FROM ledger WHERE id = ?').get(id);
  },

  getFilteredJobs: (limit: number, offset: number, status?: string, source?: string, search?: string) => {
    let query = 'SELECT * FROM ledger WHERE 1=1';
    const params: any[] = [];

    if (status && status !== 'ALL') {
      query += ' AND status = ?';
      params.push(status);
    }
    if (source && source !== 'ALL') {
      query += ' AND source_type = ?';
      params.push(source);
    }
    if (search) {
      query += ' AND original_filename LIKE ?';
      params.push(`%${search}%`);
    }

    query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    return db.prepare(query).all(...params);
  },

  getFilteredJobsCount: (status?: string, source?: string, search?: string) => {
    let query = 'SELECT COUNT(*) as count FROM ledger WHERE 1=1';
    const params: any[] = [];

    if (status && status !== 'ALL') {
      query += ' AND status = ?';
      params.push(status);
    }
    if (source && source !== 'ALL') {
      query += ' AND source_type = ?';
      params.push(source);
    }
    if (search) {
      query += ' AND original_filename LIKE ?';
      params.push(`%${search}%`);
    }

    const row = db.prepare(query).get(...params) as any;
    return row.count;
  },

  getPendingJobs: (): any[] => {
    return db.prepare("SELECT * FROM ledger WHERE status = 'PENDING'").all();
  },

  getDownloadingFlacapiJobs: (): any[] => {
    return db.prepare("SELECT * FROM ledger WHERE status = 'DOWNLOADING' AND source_type = 'FLACAPI'").all();
  },

  getActiveFlacapiJobs: (): any[] => {
    return db.prepare("SELECT * FROM ledger WHERE status IN ('DOWNLOADING', 'PENDING') AND source_type = 'FLACAPI'").all();
  },

  updateJobAfterDownload: (id: string, contentHash: string, fileSize: number, originalFilename: string, status: string, isrc: string | null = null) => {
    const stmt = db.prepare(`
      UPDATE ledger 
      SET content_hash = ?, file_size = ?, original_filename = ?, status = ?, source_reference = COALESCE(?, source_reference) 
      WHERE id = ?
    `);
    stmt.run(contentHash, fileSize, originalFilename, status, isrc, id);
  },

  checkExistsByReference: (sourceReference: string): any => {
    const row = db.prepare('SELECT id, status, final_path FROM ledger WHERE source_reference = ?').get(sourceReference);
    return row;
  },

  checkExistsByIsrc: (isrc: string): any => {
    const row = db.prepare(`
      SELECT id, status, final_path 
      FROM ledger 
      WHERE source_reference = ? 
         OR (original_filename = ? AND status IN ('DOWNLOADING', 'PENDING'))
    `).get(isrc, `ISRC: ${isrc}`);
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

  cleanupGhostRecords: (libraryDir: string) => {
    const completedJobs = db.prepare("SELECT id, final_path FROM ledger WHERE status = 'COMPLETED'").all() as any[];
    let cleaned = 0;

    for (const job of completedJobs) {
      if (job.final_path) {
        const absolutePath = path.join(libraryDir, job.final_path.replace('/library/', ''));
        if (!fs.existsSync(absolutePath)) {
          const stmt = db.prepare("UPDATE ledger SET status = 'MISSING', error_reason = 'File deleted from library' WHERE id = ?");
          stmt.run(job.id);
          cleaned++;
        }
      }
    }
    
    if (cleaned > 0) {
       console.log(`[Ledger] Ghost Cleanup: Marked ${cleaned} missing files as MISSING.`);
    }
    return cleaned;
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
  },

  getSystemStats: () => {
    const stats = db.prepare(`
      SELECT 
        COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as totalMusic,
        SUM(CASE WHEN status = 'COMPLETED' THEN file_size ELSE 0 END) as totalSize,
        COUNT(CASE WHEN status IN ('PENDING', 'DOWNLOADING') THEN 1 END) as pending,
        COUNT(CASE WHEN status = 'FAILED' THEN 1 END) as failed,
        COUNT(CASE WHEN status = 'ACTION_NEEDED' THEN 1 END) as actionNeeded
      FROM ledger
    `).get() as any;

    return {
      totalMusic: stats.totalMusic || 0,
      totalSize: stats.totalSize || 0,
      pending: stats.pending || 0,
      failed: stats.failed || 0,
      actionNeeded: stats.actionNeeded || 0,
    };
  },

  backfillFileSizes: (libraryDir: string) => {
    const entries = db.prepare("SELECT id, final_path FROM ledger WHERE status = 'COMPLETED' AND file_size IS NULL").all() as any[];
    
    if (entries.length === 0) return;

    console.log(`[Backfill] Found ${entries.length} records missing file_size. Starting backfill...`);
    
    const stmt = db.prepare("UPDATE ledger SET file_size = ? WHERE id = ?");
    
    let updated = 0;
    for (const entry of entries) {
      if (!entry.final_path) continue;
      
      const absolutePath = path.join(libraryDir, entry.final_path.replace('/library/', ''));
      if (fs.existsSync(absolutePath)) {
        const stats = fs.statSync(absolutePath);
        stmt.run(stats.size, entry.id);
        updated++;
      }
    }
    console.log(`[Backfill] Successfully updated ${updated} records.`);
  }
};

export default ledgerModel;
