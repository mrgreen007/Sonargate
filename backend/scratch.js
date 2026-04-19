const db = require('better-sqlite3')('data/sonargate.sqlite');
console.log(db.prepare('SELECT active_channels FROM telegram_configs').get().active_channels);
