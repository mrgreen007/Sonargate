import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

// Data directory — absolute by default, overridable via environment.
// In Docker this resolves to the volume-mounted /app/data.
// In development, DATABASE_PATH or DATA_DIR can point elsewhere.
const dataDir = process.env.DATA_DIR || path.resolve(__dirname, '../../..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Database file path — can also be overridden independently
const dbPath = process.env.DATABASE_PATH || path.join(dataDir, 'sonargate.sqlite');

const db = new Database(dbPath, { 
  verbose: process.env.NODE_ENV === 'development' ? console.log : undefined 
});

// Enforce foreign keys and WAL mode for better concurrency performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export default db;
