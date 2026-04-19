import db from './db';

const telegramModel = {
  getConfig: (): any => {
    return db.prepare('SELECT * FROM telegram_configs ORDER BY id DESC LIMIT 1').get();
  },

  saveConfig: (apiId: string, apiHash: string, sessionString: string, activeChannels: string = '[]') => {
    const stmt = db.prepare(`
      INSERT INTO telegram_configs (api_id, api_hash, session_string, active_channels) 
      VALUES (?, ?, ?, ?)
    `);
    stmt.run(apiId, apiHash, sessionString, activeChannels);
  },

  updateSession: (id: number, sessionString: string) => {
    const stmt = db.prepare('UPDATE telegram_configs SET session_string = ? WHERE id = ?');
    stmt.run(sessionString, id);
  },

  updateActiveChannels: (id: number, channelsJson: string) => {
    const stmt = db.prepare('UPDATE telegram_configs SET active_channels = ? WHERE id = ?');
    stmt.run(channelsJson, id);
  }
};

export default telegramModel;
