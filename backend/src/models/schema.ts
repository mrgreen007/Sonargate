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
        source_type TEXT NOT NULL, -- 'TELEGRAM' | 'LOCAL'
        source_reference TEXT NOT NULL, -- Message ID (tg_123) or identifier
        content_hash TEXT, -- SHA-256 hash of file content for cross-source dedup
        source_channel TEXT, -- New Tracker
        original_filename TEXT NOT NULL,
        final_path TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING' | 'COMPLETED' | 'FAILED' | 'ACTION_NEEDED'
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

    // Seed default settings if empty
    const checkSettings = db.prepare("SELECT COUNT(*) as count FROM system_settings").get() as any;
    if (checkSettings.count === 0) {
      const stmt = db.prepare("INSERT INTO system_settings (key, value) VALUES (?, ?)");
      stmt.run('output_template', '/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac');
      stmt.run('missing_tag_action', 'manual');
      stmt.run('validation_mode', 'strict');
    }

    try {
      db.exec(`ALTER TABLE ledger ADD COLUMN source_channel TEXT;`);
    } catch(_e) { /* column might already exist */ }
    try {
      db.exec(`ALTER TABLE ledger ADD COLUMN content_hash TEXT;`);
    } catch(_e) { /* column might already exist */ }
    try {
      db.exec(`ALTER TABLE ledger ADD COLUMN file_size INTEGER;`);
    } catch(_e) { /* column might already exist */ }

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
