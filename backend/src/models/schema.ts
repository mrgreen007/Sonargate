import db from './db';

const initDatabase = () => {
  // Execute table creations in a single transaction for safety
  const runInit = db.transaction(() => {
    
    // 1. Users Table
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 2. Ledger Table
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL, -- 'TELEGRAM' | 'LOCAL' | 'FLACAPI' | 'LIBRARY'
        source_reference TEXT NOT NULL, -- Message ID (tg_ch_id), ISRC, or file hash
        content_hash TEXT, -- SHA-256 hash of file content for cross-source dedup
        audio_md5 TEXT, -- FLAC STREAMINFO decoded PCM MD5
        isrc TEXT, -- Track ISRC extracted from tags or Flacapi
        source_channel TEXT, -- Telegram channelId or Flacapi trackId
        original_filename TEXT NOT NULL,
        final_path TEXT,
        file_size INTEGER,
        artist TEXT,
        album TEXT,
        title TEXT,
        track TEXT,
        duration REAL,
        sample_rate INTEGER,
        bits_per_sample INTEGER,
        status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING' | 'DOWNLOADING' | 'COMPLETED' | 'FAILED' | 'ACTION_NEEDED' | 'MISSING'
        error_reason TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 3. Telegram Configs Table
    db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_configs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        api_id TEXT NOT NULL,
        api_hash TEXT NOT NULL,
        active_channels TEXT, -- Stored as JSON string
        session_string TEXT
      )
    `);

    // 4. System Settings (Config/Rules)
    db.exec(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);

    // 5. Superseded Telegram References (prevents re-download loops after Refresh Library / Hi-Res upgrades)
    db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_superseded_refs (
        source_reference TEXT PRIMARY KEY,
        winner_id TEXT,
        reason TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tg_superseded_winner ON telegram_superseded_refs(winner_id);
    `);

    // Seed default settings if missing
    const insertSetting = db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)");
    insertSetting.run('missing_tag_action', 'manual');
    insertSetting.run('validation_mode', 'strict');
    insertSetting.run('auto_enrich_metadata', 'true');
    insertSetting.run('auto_cover_art', 'true');

    const alterColumns = [
      'ALTER TABLE ledger ADD COLUMN source_channel TEXT;',
      'ALTER TABLE ledger ADD COLUMN content_hash TEXT;',
      'ALTER TABLE ledger ADD COLUMN file_size INTEGER;',
      'ALTER TABLE ledger ADD COLUMN audio_md5 TEXT;',
      'ALTER TABLE ledger ADD COLUMN isrc TEXT;',
      'ALTER TABLE ledger ADD COLUMN artist TEXT;',
      'ALTER TABLE ledger ADD COLUMN album TEXT;',
      'ALTER TABLE ledger ADD COLUMN title TEXT;',
      'ALTER TABLE ledger ADD COLUMN track TEXT;',
      'ALTER TABLE ledger ADD COLUMN duration REAL;',
      'ALTER TABLE ledger ADD COLUMN sample_rate INTEGER;',
      'ALTER TABLE ledger ADD COLUMN bits_per_sample INTEGER;'
    ];
    for (const sql of alterColumns) {
      try {
        db.exec(sql);
      } catch (_e) { /* column might already exist */ }
    }

    // Deduplicate any pre-existing rows pointing to the same final_path before creating UNIQUE index
    // Keep COMPLETED > ACTION_NEEDED > PENDING > DOWNLOADING > MISSING, and newest created_at
    try {
      db.exec(`
        DELETE FROM ledger
        WHERE final_path IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM ledger l2
            WHERE l2.final_path = ledger.final_path
              AND (
                (CASE l2.status WHEN 'COMPLETED' THEN 1 WHEN 'ACTION_NEEDED' THEN 2 WHEN 'PENDING' THEN 3 WHEN 'DOWNLOADING' THEN 4 WHEN 'MISSING' THEN 5 ELSE 6 END)
                < (CASE ledger.status WHEN 'COMPLETED' THEN 1 WHEN 'ACTION_NEEDED' THEN 2 WHEN 'PENDING' THEN 3 WHEN 'DOWNLOADING' THEN 4 WHEN 'MISSING' THEN 5 ELSE 6 END)
                OR (
                  (CASE l2.status WHEN 'COMPLETED' THEN 1 WHEN 'ACTION_NEEDED' THEN 2 WHEN 'PENDING' THEN 3 WHEN 'DOWNLOADING' THEN 4 WHEN 'MISSING' THEN 5 ELSE 6 END)
                  = (CASE ledger.status WHEN 'COMPLETED' THEN 1 WHEN 'ACTION_NEEDED' THEN 2 WHEN 'PENDING' THEN 3 WHEN 'DOWNLOADING' THEN 4 WHEN 'MISSING' THEN 5 ELSE 6 END)
                  AND (l2.created_at > ledger.created_at OR (l2.created_at = ledger.created_at AND l2.rowid > ledger.rowid))
                )
              )
          );
      `);
    } catch (_err) {
      // Ignore if table empty or unable to dedup
    }

    // Clean up any invalid/spam ISRC values (non-ISO 3901) from prior imports
    try {
      db.exec(`
        UPDATE ledger
        SET isrc = NULL
        WHERE isrc IS NOT NULL
          AND NOT (
            upper(replace(replace(isrc, '-', ''), ' ', ''))
            GLOB '[A-Z][A-Z][A-Z0-9][A-Z0-9][A-Z0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
          );
      `);
    } catch (_err) {
      // Ignore cleanup error
    }

    // Indexes for fast deduplication & library reconciliation
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_final_path ON ledger(final_path) WHERE final_path IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_ledger_content_hash ON ledger(content_hash);
      CREATE INDEX IF NOT EXISTS idx_ledger_audio_md5 ON ledger(audio_md5);
      CREATE INDEX IF NOT EXISTS idx_ledger_isrc ON ledger(isrc);
      CREATE INDEX IF NOT EXISTS idx_ledger_source_ref ON ledger(source_reference);
      CREATE INDEX IF NOT EXISTS idx_ledger_status ON ledger(status);
      CREATE INDEX IF NOT EXISTS idx_ledger_artist_title ON ledger(artist, title);
    `);

    // Migration: Update old Telegram source_reference to new format tg_{channel}_{id}
    try {
      db.exec(`
        UPDATE ledger 
        SET source_reference = 'tg_' || source_channel || '_' || substr(source_reference, 4) 
        WHERE source_type = 'TELEGRAM' 
        AND source_reference NOT LIKE 'tg_%\\_%' ESCAPE '\\'
        AND source_channel IS NOT NULL;
      `);
    } catch(err) {
      console.error("[Migration] Failed to update Telegram references:", err);
    }
  });

  runInit();
};

export { 
  initDatabase
 };
