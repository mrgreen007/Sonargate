import db from './db';
import fs from 'fs';
import { fromLibraryDbPath } from '../utils/paths';

export interface LedgerMetadataUpdate {
  contentHash?: string | null;
  audioMd5?: string | null;
  isrc?: string | null;
  fileSize?: number | null;
  artist?: string | null;
  album?: string | null;
  title?: string | null;
  track?: string | null;
  duration?: number | null;
  sampleRate?: number | null;
  bitsPerSample?: number | null;
  originalFilename?: string | null;
}

const preserveDisplacedTelegramRowsAtPath = (finalPath: string, winnerId: string, reason: string) => {
  const displacedRows = db
    .prepare(`SELECT id, source_type, source_reference, status FROM ledger WHERE final_path = ? AND id != ?`)
    .all(finalPath, winnerId) as any[];
  for (const displaced of displacedRows) {
    if (displaced.status !== 'MISSING' && displaced.source_type === 'TELEGRAM') {
      ledgerModel.recordSupersededTelegramRef(displaced.source_reference, winnerId, reason);
    }
    ledgerModel.repointSupersededWinner(displaced.id, winnerId);
  }
  db.prepare(`DELETE FROM ledger WHERE final_path = ? AND id != ?`).run(finalPath, winnerId);
};

const ledgerModel = {
  createPendingJob: (
    id: string,
    sourceType: string,
    sourceReference: string,
    originalFilename: string,
    sourceChannel: string | null = null,
    contentHash: string | null = null,
    fileSize: number | null = null,
    isrc: string | null = null
  ) => {
    const stmt = db.prepare(`
      INSERT INTO ledger (id, source_type, source_reference, original_filename, source_channel, content_hash, status, file_size, isrc)
      VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
    `);

    const safeFileSize = (typeof fileSize === 'number' && !isNaN(fileSize)) ? fileSize : null;

    stmt.run(id, sourceType, sourceReference, originalFilename, sourceChannel, contentHash, safeFileSize, isrc);
    return id;
  },

  updateJobStatus: (id: string, status: string, finalPath: string | null = null, errorReason: string | null = null) => {
    const tx = db.transaction(() => {
      if (finalPath) {
        // Maintain 1 file = 1 ledger entry invariant by removing stale MISSING rows at this exact path
        db.prepare(`DELETE FROM ledger WHERE final_path = ? AND id != ? AND status = 'MISSING'`).run(finalPath, id);
      }
      db.prepare(`
        UPDATE ledger SET status = ?, final_path = ?, error_reason = ? WHERE id = ?
      `).run(status, finalPath, errorReason, id);
    });
    tx();
  },

  updateJobWithHash: (id: string, contentHash: string, status: string = 'PENDING') => {
    const stmt = db.prepare(`
      UPDATE ledger SET content_hash = ?, status = ? WHERE id = ?
    `);
    stmt.run(contentHash, status, id);
  },

  updateContentMetadata: (id: string, meta: LedgerMetadataUpdate) => {
    const stmt = db.prepare(`
      UPDATE ledger SET
        content_hash = COALESCE(?, content_hash),
        audio_md5 = COALESCE(?, audio_md5),
        isrc = COALESCE(?, isrc),
        file_size = COALESCE(?, file_size),
        artist = COALESCE(?, artist),
        album = COALESCE(?, album),
        title = COALESCE(?, title),
        track = COALESCE(?, track),
        duration = COALESCE(?, duration),
        sample_rate = COALESCE(?, sample_rate),
        bits_per_sample = COALESCE(?, bits_per_sample),
        original_filename = COALESCE(?, original_filename)
      WHERE id = ?
    `);
    stmt.run(
      meta.contentHash ?? null,
      meta.audioMd5 ?? null,
      meta.isrc ?? null,
      meta.fileSize ?? null,
      meta.artist ?? null,
      meta.album ?? null,
      meta.title ?? null,
      meta.track ?? null,
      meta.duration ?? null,
      meta.sampleRate ?? null,
      meta.bitsPerSample ?? null,
      meta.originalFilename ?? null,
      id
    );
  },

  completeJob: (
    id: string,
    status: string,
    finalPath: string | null,
    errorReason: string | null,
    meta: LedgerMetadataUpdate,
    options?: { replaceJobId?: string; bumpTimestamp?: boolean }
  ) => {
    const tx = db.transaction(() => {
      if (options?.replaceJobId && options.replaceJobId !== id) {
        const replacedRow = db
          .prepare('SELECT id, source_type, source_reference, status FROM ledger WHERE id = ?')
          .get(options.replaceJobId) as any;
        if (replacedRow?.status !== 'MISSING' && replacedRow?.source_type === 'TELEGRAM') {
          ledgerModel.recordSupersededTelegramRef(
            replacedRow.source_reference,
            id,
            'Superseded by higher-quality track upgrade'
          );
        }
        ledgerModel.repointSupersededWinner(options.replaceJobId, id);
        db.prepare('DELETE FROM ledger WHERE id = ?').run(options.replaceJobId);
      }
      if (finalPath) {
        preserveDisplacedTelegramRowsAtPath(finalPath, id, 'Replaced at canonical library path');
      }

      const sql = `
        UPDATE ledger SET
          status = ?,
          final_path = ?,
          error_reason = ?,
          content_hash = COALESCE(?, content_hash),
          audio_md5 = COALESCE(?, audio_md5),
          isrc = COALESCE(?, isrc),
          file_size = COALESCE(?, file_size),
          artist = COALESCE(?, artist),
          album = COALESCE(?, album),
          title = COALESCE(?, title),
          track = COALESCE(?, track),
          duration = COALESCE(?, duration),
          sample_rate = COALESCE(?, sample_rate),
          bits_per_sample = COALESCE(?, bits_per_sample),
          original_filename = COALESCE(?, original_filename)
          ${options?.bumpTimestamp ? ', created_at = CURRENT_TIMESTAMP' : ''}
        WHERE id = ?
      `;

      db.prepare(sql).run(
        status,
        finalPath,
        errorReason,
        meta.contentHash ?? null,
        meta.audioMd5 ?? null,
        meta.isrc ?? null,
        meta.fileSize ?? null,
        meta.artist ?? null,
        meta.album ?? null,
        meta.title ?? null,
        meta.track ?? null,
        meta.duration ?? null,
        meta.sampleRate ?? null,
        meta.bitsPerSample ?? null,
        meta.originalFilename ?? null,
        id
      );
    });
    tx();
  },

  upsertLibraryEntry: (params: {
    id: string;
    sourceType: string;
    sourceReference: string;
    sourceChannel?: string | null;
    originalFilename: string;
    finalPath: string;
    status: string;
    errorReason?: string | null;
    meta: LedgerMetadataUpdate;
    reconcileMissingId?: string | null;
    createdAt?: string | null;
  }) => {
    const tx = db.transaction(() => {
      if (params.reconcileMissingId) {
        preserveDisplacedTelegramRowsAtPath(params.finalPath, params.reconcileMissingId, 'Reconciled library entry');
        db.prepare(`
          UPDATE ledger SET
            final_path = ?,
            status = ?,
            error_reason = ?,
            original_filename = ?,
            content_hash = COALESCE(?, content_hash),
            audio_md5 = COALESCE(?, audio_md5),
            isrc = COALESCE(?, isrc),
            file_size = COALESCE(?, file_size),
            artist = COALESCE(?, artist),
            album = COALESCE(?, album),
            title = COALESCE(?, title),
            track = COALESCE(?, track),
            duration = COALESCE(?, duration),
            sample_rate = COALESCE(?, sample_rate),
            bits_per_sample = COALESCE(?, bits_per_sample)
          WHERE id = ?
        `).run(
          params.finalPath,
          params.status,
          params.errorReason ?? null,
          params.originalFilename,
          params.meta.contentHash ?? null,
          params.meta.audioMd5 ?? null,
          params.meta.isrc ?? null,
          params.meta.fileSize ?? null,
          params.meta.artist ?? null,
          params.meta.album ?? null,
          params.meta.title ?? null,
          params.meta.track ?? null,
          params.meta.duration ?? null,
          params.meta.sampleRate ?? null,
          params.meta.bitsPerSample ?? null,
          params.reconcileMissingId
        );
        return params.reconcileMissingId;
      }

      const existingByPath = db.prepare('SELECT id FROM ledger WHERE final_path = ?').get(params.finalPath) as any;
      if (existingByPath) {
        db.prepare(`
          UPDATE ledger SET
            status = ?,
            error_reason = ?,
            original_filename = ?,
            content_hash = COALESCE(?, content_hash),
            audio_md5 = COALESCE(?, audio_md5),
            isrc = COALESCE(?, isrc),
            file_size = COALESCE(?, file_size),
            artist = COALESCE(?, artist),
            album = COALESCE(?, album),
            title = COALESCE(?, title),
            track = COALESCE(?, track),
            duration = COALESCE(?, duration),
            sample_rate = COALESCE(?, sample_rate),
            bits_per_sample = COALESCE(?, bits_per_sample)
          WHERE id = ?
        `).run(
          params.status,
          params.errorReason ?? null,
          params.originalFilename,
          params.meta.contentHash ?? null,
          params.meta.audioMd5 ?? null,
          params.meta.isrc ?? null,
          params.meta.fileSize ?? null,
          params.meta.artist ?? null,
          params.meta.album ?? null,
          params.meta.title ?? null,
          params.meta.track ?? null,
          params.meta.duration ?? null,
          params.meta.sampleRate ?? null,
          params.meta.bitsPerSample ?? null,
          existingByPath.id
        );
        return existingByPath.id;
      }

      db.prepare(`
        INSERT INTO ledger (
          id, source_type, source_reference, source_channel, original_filename,
          final_path, status, error_reason, content_hash, audio_md5, isrc,
          file_size, artist, album, title, track, duration, sample_rate, bits_per_sample,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        params.id,
        params.sourceType,
        params.sourceReference,
        params.sourceChannel ?? null,
        params.originalFilename,
        params.finalPath,
        params.status,
        params.errorReason ?? null,
        params.meta.contentHash ?? null,
        params.meta.audioMd5 ?? null,
        params.meta.isrc ?? null,
        params.meta.fileSize ?? null,
        params.meta.artist ?? null,
        params.meta.album ?? null,
        params.meta.title ?? null,
        params.meta.track ?? null,
        params.meta.duration ?? null,
        params.meta.sampleRate ?? null,
        params.meta.bitsPerSample ?? null,
        params.createdAt ?? null
      );
      return params.id;
    });
    return tx();
  },

  getRecentJobs: (limit: number = 100) => {
    return db.prepare('SELECT * FROM ledger ORDER BY created_at DESC LIMIT ?').all(limit);
  },

  getJobById: (id: string): any => {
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
      query += ' AND (original_filename LIKE ? OR artist LIKE ? OR title LIKE ? OR album LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }

    query += ' ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?';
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
      query += ' AND (original_filename LIKE ? OR artist LIKE ? OR title LIKE ? OR album LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like, like);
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

  getInterruptedNonFlacapiDownloads: (): any[] => {
    return db.prepare("SELECT * FROM ledger WHERE status = 'DOWNLOADING' AND source_type != 'FLACAPI'").all();
  },

  getActiveFlacapiJobs: (): any[] => {
    return db.prepare("SELECT * FROM ledger WHERE status IN ('DOWNLOADING', 'PENDING') AND source_type = 'FLACAPI'").all();
  },

  updateJobAfterDownload: (id: string, contentHash: string, fileSize: number, originalFilename: string, status: string, isrc: string | null = null) => {
    const stmt = db.prepare(`
      UPDATE ledger
      SET content_hash = ?, file_size = ?, original_filename = ?, status = ?,
          source_reference = COALESCE(?, source_reference),
          isrc = COALESCE(?, isrc)
      WHERE id = ?
    `);
    stmt.run(contentHash, fileSize, originalFilename, status, isrc, isrc, id);
  },

  checkExistsByReference: (sourceReference: string): any => {
    return db.prepare('SELECT * FROM ledger WHERE source_reference = ?').get(sourceReference);
  },

  checkExistsByIsrc: (isrc: string): any => {
    const clean = isrc.trim();
    return db.prepare(`
      SELECT *
      FROM ledger
      WHERE (LOWER(isrc) = LOWER(?) OR LOWER(source_reference) = LOWER(?) OR (original_filename = ? AND status IN ('DOWNLOADING', 'PENDING')))
        AND status NOT IN ('FAILED', 'MISSING')
      ORDER BY CASE status
        WHEN 'DOWNLOADING' THEN 1
        WHEN 'PENDING' THEN 2
        WHEN 'COMPLETED' THEN 3
        WHEN 'ACTION_NEEDED' THEN 4
        ELSE 5
      END ASC
      LIMIT 1
    `).get(clean, clean, `ISRC: ${clean}`);
  },

  checkExistsByHash: (contentHash: string): any => {
    return db.prepare(`
      SELECT * FROM ledger
      WHERE content_hash = ? AND status NOT IN ('FAILED', 'MISSING')
      ORDER BY CASE status WHEN 'COMPLETED' THEN 1 WHEN 'ACTION_NEEDED' THEN 2 ELSE 3 END ASC
      LIMIT 1
    `).get(contentHash);
  },

  checkExistsByAudioMd5: (audioMd5: string): any => {
    return db.prepare(`
      SELECT * FROM ledger
      WHERE audio_md5 = ? AND status NOT IN ('FAILED', 'MISSING')
      ORDER BY CASE status WHEN 'COMPLETED' THEN 1 WHEN 'ACTION_NEEDED' THEN 2 ELSE 3 END ASC
      LIMIT 1
    `).get(audioMd5);
  },

  checkExistsByFinalPath: (finalPath: string): any => {
    return db.prepare('SELECT * FROM ledger WHERE final_path = ?').get(finalPath);
  },

  findByTrackSignature: (artist?: string | null, album?: string | null, title?: string | null, duration?: number | null): any[] => {
    if (!artist || !title) return [];
    const normArtist = artist.trim().toLowerCase();
    const normTitle = title.trim().toLowerCase();
    const rows = db.prepare(`
      SELECT * FROM ledger
      WHERE status IN ('COMPLETED', 'ACTION_NEEDED')
        AND LOWER(TRIM(artist)) = ?
        AND LOWER(TRIM(title)) = ?
    `).all(normArtist, normTitle) as any[];

    return rows.filter(row => {
      // If both have album and they differ substantially, still match if ISRC/audio_md5 matched earlier;
      // for track signature match, require album match if both present OR duration within 2.5s
      const sameAlbum = !album || !row.album || row.album.trim().toLowerCase() === album.trim().toLowerCase();
      const closeDuration = !duration || !row.duration || Math.abs(Number(duration) - Number(row.duration)) <= 2.5;
      return sameAlbum && closeDuration;
    });
  },

  findTelegramPreDownloadMatch: (params: {
    fileSize?: number | null;
    fileName?: string | null;
    performer?: string | null;
    title?: string | null;
    duration?: number | null;
    expectedFinalPath?: string | null;
  }): any => {
    const { fileSize, fileName, performer, title, duration, expectedFinalPath } = params;

    // Derive fallback artist/title clues from Telegram filename when DocumentAttributeAudio is absent
    let effectiveArtist = performer?.trim() || null;
    let effectiveTitle = title?.trim() || null;
    if (fileName && (!effectiveArtist || !effectiveTitle)) {
      const cleanBase = fileName.replace(/\.(flac|m4a)$/i, '').replace(/^\d{1,3}\s*[-.]\s*/, '').trim();
      const parts = cleanBase.split(' - ').map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        effectiveArtist = effectiveArtist || parts[0];
        effectiveTitle = effectiveTitle || parts.slice(1).join(' - ');
      } else if (!effectiveTitle && cleanBase) {
        effectiveTitle = cleanBase;
      }
    }

    // 1. Exact size + filename match against active/completed records
    if (fileSize && fileName) {
      const bySizeAndName = db.prepare(`
        SELECT * FROM ledger
        WHERE status IN ('COMPLETED', 'ACTION_NEEDED', 'PENDING', 'DOWNLOADING')
          AND file_size = ?
          AND LOWER(original_filename) = LOWER(?)
        LIMIT 1
      `).get(fileSize, fileName);
      if (bySizeAndName) return bySizeAndName;

      // 1b. Exact size + matching track title (covers renamed canonical files like "01 - Title.flac")
      if (effectiveTitle) {
        const bySizeAndTitle = db.prepare(`
          SELECT * FROM ledger
          WHERE status IN ('COMPLETED', 'ACTION_NEEDED')
            AND file_size = ?
            AND LOWER(TRIM(title)) = LOWER(TRIM(?))
          LIMIT 1
        `).get(fileSize, effectiveTitle);
        if (bySizeAndTitle) return bySizeAndTitle;
      }
    }

    // 2. Exact expected canonical final_path match
    if (expectedFinalPath) {
      const byPath = db.prepare(`
        SELECT * FROM ledger
        WHERE status IN ('COMPLETED', 'ACTION_NEEDED')
          AND final_path = ?
        LIMIT 1
      `).get(expectedFinalPath) as any;
      if (byPath) return byPath;
    }

    // 3. Artist + Title + Duration match (DocumentAttributeAudio or parsed "Artist - Title" filename)
    if (effectiveArtist && effectiveTitle) {
      const candidates = db.prepare(`
        SELECT * FROM ledger
        WHERE status IN ('COMPLETED', 'ACTION_NEEDED', 'PENDING', 'DOWNLOADING')
          AND LOWER(TRIM(artist)) = LOWER(TRIM(?))
          AND LOWER(TRIM(title)) = LOWER(TRIM(?))
      `).all(effectiveArtist, effectiveTitle) as any[];

      for (const row of candidates) {
        if (!duration || !row.duration || Math.abs(Number(duration) - Number(row.duration)) <= 2.5) {
          return row;
        }
      }
    }

    // 3b. Safe fallback when Title + Duration match closely, handling multi-artist separator variations
    // or Telegram filenames without an "Artist - " prefix (e.g., "05. Rama Theme.flac")
    if (effectiveTitle && typeof duration === 'number' && duration > 0) {
      const titleCandidates = db.prepare(`
        SELECT * FROM ledger
        WHERE status IN ('COMPLETED', 'ACTION_NEEDED', 'PENDING', 'DOWNLOADING')
          AND LOWER(TRIM(title)) = LOWER(TRIM(?))
          AND duration IS NOT NULL
      `).all(effectiveTitle) as any[];

      const durationMatches = titleCandidates.filter(
        (row) => row.duration && Math.abs(Number(duration) - Number(row.duration)) <= 2.0
      );

      if (effectiveArtist) {
        const tokenizeArtists = (raw: string): string[] =>
          raw
            .toLowerCase()
            .split(/[,&/;+]|\bfeat\.?\b|\bft\.?\b/i)
            .map((part) => part.trim())
            .filter((part) => part.length >= 2);

        const incomingTokens = tokenizeArtists(effectiveArtist);
        for (const row of durationMatches) {
          if (!row.artist) continue;
          const rowTokens = new Set(tokenizeArtists(String(row.artist)));
          const hasOverlap = incomingTokens.some((tok) => rowTokens.has(tok));
          if (hasOverlap) {
            return row;
          }
        }
      } else if (durationMatches.length === 1) {
        return durationMatches[0];
      } else if (durationMatches.length > 1) {
        const firstArtist = (durationMatches[0].artist || '').trim().toLowerCase();
        if (firstArtist && durationMatches.every((r) => (r.artist || '').trim().toLowerCase() === firstArtist)) {
          return durationMatches[0];
        }
      }
    }

    return null;
  },

  recordSupersededTelegramRef: (sourceReference?: string | null, winnerId?: string | null, reason?: string | null) => {
    if (!sourceReference || !sourceReference.startsWith('tg_') || !winnerId) return;
    db.prepare(`
      INSERT INTO telegram_superseded_refs (source_reference, winner_id, reason, created_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(source_reference) DO UPDATE SET
        winner_id = excluded.winner_id,
        reason = excluded.reason,
        created_at = CURRENT_TIMESTAMP
    `).run(sourceReference, winnerId, reason ?? 'Superseded duplicate in library');
  },

  repointSupersededWinner: (oldWinnerId?: string | null, newWinnerId?: string | null) => {
    if (!oldWinnerId || !newWinnerId || oldWinnerId === newWinnerId) return;
    db.prepare('UPDATE telegram_superseded_refs SET winner_id = ? WHERE winner_id = ?').run(newWinnerId, oldWinnerId);
  },

  isSupersededTelegramRefActive: (sourceReference: string): boolean => {
    const entry = db.prepare('SELECT * FROM telegram_superseded_refs WHERE source_reference = ?').get(sourceReference) as any;
    if (!entry) return false;

    if (entry.winner_id) {
      const winner = db.prepare('SELECT id, status, final_path FROM ledger WHERE id = ?').get(entry.winner_id) as any;
      if (winner && (winner.status === 'COMPLETED' || winner.status === 'ACTION_NEEDED') && winner.final_path) {
        if (fs.existsSync(fromLibraryDbPath(winner.final_path))) {
          return true;
        }
      }
    }

    // Winner was deleted or went missing — clean up stale block so track can be re-downloaded
    db.prepare('DELETE FROM telegram_superseded_refs WHERE source_reference = ?').run(sourceReference);
    return false;
  },

  getLibraryEntries: (): any[] => {
    return db.prepare(`
      SELECT * FROM ledger
      WHERE final_path IS NOT NULL
        AND status IN ('COMPLETED', 'ACTION_NEEDED', 'MISSING')
    `).all() as any[];
  },

  getCompletedEntries: (): any[] => {
    return db.prepare(`
      SELECT * FROM ledger
      WHERE status = 'COMPLETED' AND final_path IS NOT NULL
    `).all() as any[];
  },

  deleteJob: (id: string) => {
    db.prepare('DELETE FROM ledger WHERE id = ?').run(id);
  },

  getCompletedCountForChannel: (channelId: string): number => {
    const row = db.prepare(`
      SELECT COUNT(*) as count
      FROM ledger
      WHERE source_channel = ? AND source_type = 'TELEGRAM' AND status = 'COMPLETED'
    `).get(channelId) as any;
    return row.count;
  },

  cleanupGhostRecords: (_libraryDir?: string) => {
    const activeJobs = db.prepare(
      "SELECT id, final_path FROM ledger WHERE status IN ('COMPLETED', 'ACTION_NEEDED') AND final_path IS NOT NULL"
    ).all() as any[];
    let cleaned = 0;

    for (const job of activeJobs) {
      if (job.final_path) {
        const absolutePath = fromLibraryDbPath(job.final_path);
        if (!fs.existsSync(absolutePath)) {
          db.prepare("UPDATE ledger SET status = 'MISSING', error_reason = 'File deleted from library' WHERE id = ?").run(job.id);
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
        SUM(CASE WHEN status = 'COMPLETED' THEN COALESCE(file_size, 0) ELSE 0 END) as totalSize,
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

  backfillFileSizes: (_libraryDir?: string) => {
    const entries = db.prepare("SELECT id, final_path FROM ledger WHERE status = 'COMPLETED' AND file_size IS NULL AND final_path IS NOT NULL").all() as any[];
    if (entries.length === 0) return;

    console.log(`[Backfill] Found ${entries.length} records missing file_size. Starting backfill...`);
    const stmt = db.prepare("UPDATE ledger SET file_size = ? WHERE id = ?");

    let updated = 0;
    for (const entry of entries) {
      if (!entry.final_path) continue;
      const absolutePath = fromLibraryDbPath(entry.final_path);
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
