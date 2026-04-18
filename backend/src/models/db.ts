import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

// Ensure the data directory exists
const dataDir = path.join(__dirname, '../../..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Database path resolves to the host-mapped /data directory
const dbPath = process.env.DATABASE_PATH || path.join(dataDir, 'sonargate.sqlite');

const db = new Database(dbPath, { 
  verbose: process.env.NODE_ENV === 'development' ? console.log : undefined 
});

// Enforce foreign keys and WAL mode for better concurrency performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export default db;
