"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const db_1 = __importDefault(require("./db"));
const settingsModel = {
    getAllSettings: () => {
        const rows = db_1.default.prepare('SELECT key, value FROM system_settings').all();
        const settings = {};
        rows.forEach((row) => {
            settings[row.key] = row.value;
        });
        return settings;
    },
    getSetting: (key) => {
        const row = db_1.default.prepare('SELECT value FROM system_settings WHERE key = ?').get(key);
        return row ? row.value : null;
    },
    updateSetting: (key, value) => {
        // Upsert into system_settings
        const stmt = db_1.default.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        stmt.run(key, value);
        return { key, value };
    }
};
exports.default = settingsModel;
