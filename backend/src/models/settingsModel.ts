import db from './db';

const settingsModel = {
  getAllSettings: (): Record<string, string> => {
    const rows = db.prepare('SELECT key, value FROM system_settings').all();
    const settings: Record<string, string> = {};
    rows.forEach((row: any) => {
      settings[row.key] = row.value;
    });
    return settings;
  },

  getSetting: (key: string): string | null => {
    const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any;
    return row ? row.value : null;
  },

  updateSetting: (key: string, value: string) => {
    // Upsert into system_settings
    const stmt = db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    stmt.run(key, value);
    return { key, value };
  }
};

export default settingsModel;
