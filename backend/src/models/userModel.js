const db = require('./db');
const crypto = require('crypto');

const userModel = {
  getUserCount: () => {
    const row = db.prepare('SELECT COUNT(*) as count FROM users').get();
    return row.count;
  },

  createUser: (username, passwordHash, role = 'USER') => {
    const id = crypto.randomUUID();
    const targetQuery = db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)');
    targetQuery.run(id, username, passwordHash, role);
    return id;
  },

  getUserByUsername: (username) => {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  },

  getUserById: (id) => {
    return db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id);
  }
};

module.exports = userModel;
