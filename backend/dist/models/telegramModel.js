"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const db_1 = __importDefault(require("./db"));
const telegramModel = {
    getConfig: () => {
        return db_1.default.prepare('SELECT * FROM telegram_configs ORDER BY id DESC LIMIT 1').get();
    },
    saveConfig: (apiId, apiHash, sessionString, activeChannels = '[]') => {
        const stmt = db_1.default.prepare(`
      INSERT INTO telegram_configs (api_id, api_hash, session_string, active_channels) 
      VALUES (?, ?, ?, ?)
    `);
        stmt.run(apiId, apiHash, sessionString, activeChannels);
    },
    updateSession: (id, sessionString) => {
        const stmt = db_1.default.prepare('UPDATE telegram_configs SET session_string = ? WHERE id = ?');
        stmt.run(sessionString, id);
    },
    updateActiveChannels: (id, channelsJson) => {
        const stmt = db_1.default.prepare('UPDATE telegram_configs SET active_channels = ? WHERE id = ?');
        stmt.run(channelsJson, id);
    }
};
exports.default = telegramModel;
