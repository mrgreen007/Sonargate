import db from './db';
import crypto from 'crypto';

const userModel = {
  getUserCount: (): number => {
    const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as any;
    return row.count;
  },

  createUser: (username: string, passwordHash: string, role: string = 'USER') => {
    const id = crypto.randomUUID();
    const targetQuery = db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)');
    targetQuery.run(id, username, passwordHash, role);
    return id;
  },

  getUserByUsername: (username: string): any => {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  },

  getUserById: (id: string): any => {
    return db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id);
  }
};

export default userModel;
