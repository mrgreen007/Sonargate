"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const db_1 = __importDefault(require("./db"));
const crypto_1 = __importDefault(require("crypto"));
const userModel = {
    getUserCount: () => {
        const row = db_1.default.prepare('SELECT COUNT(*) as count FROM users').get();
        return row.count;
    },
    createUser: (username, passwordHash, role = 'USER') => {
        const id = crypto_1.default.randomUUID();
        const targetQuery = db_1.default.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)');
        targetQuery.run(id, username, passwordHash, role);
        return id;
    },
    getUserByUsername: (username) => {
        return db_1.default.prepare('SELECT * FROM users WHERE username = ?').get(username);
    },
    getUserById: (id) => {
        return db_1.default.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id);
    }
};
exports.default = userModel;
