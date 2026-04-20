const Database = require('better-sqlite3');
const path = require('path');
const dbPath = path.resolve(__dirname, '../data/sonargate.sqlite');
const db = new Database(dbPath);
const count = db.prepare('SELECT COUNT(*) as count FROM ledger').get().count;
console.log('Total ledger entries:', count);
db.close();
