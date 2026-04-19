"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.initDatabase = void 0;
const db_1 = __importDefault(require("./db"));
const initDatabase = () => {
    // Execute table creations in a single transaction for safety
    const runInit = db_1.default.transaction(() => {
        // 1. Users Table
        db_1.default.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
        // 2. Ledger Table
        db_1.default.exec(`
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
        db_1.default.exec(`
      CREATE TABLE IF NOT EXISTS telegram_configs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        api_id TEXT NOT NULL,
        api_hash TEXT NOT NULL,
        active_channels TEXT, -- Stored as JSON string
        session_string TEXT
      )
    `);
        // 4. System Settings (Config/Rules)
        db_1.default.exec(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);
        // Seed default settings if empty
        const checkSettings = db_1.default.prepare("SELECT COUNT(*) as count FROM system_settings").get();
        if (checkSettings.count === 0) {
            const stmt = db_1.default.prepare("INSERT INTO system_settings (key, value) VALUES (?, ?)");
            stmt.run('output_template', '/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac');
            stmt.run('missing_tag_action', 'manual');
            stmt.run('validation_mode', 'strict');
        }
        try {
            db_1.default.exec(`ALTER TABLE ledger ADD COLUMN source_channel TEXT;`);
        }
        catch (e) { }
        try {
            db_1.default.exec(`ALTER TABLE ledger ADD COLUMN content_hash TEXT;`);
        }
        catch (e) { }
    });
    runInit();
};
exports.initDatabase = initDatabase;
