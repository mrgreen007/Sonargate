import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import userModel from '../models/userModel';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: JWT_SECRET environment variable is not set in production mode.');
  }
}

const authController = {
  // Check if the system has 0 users (triggers React First-Run Setup)
  getSystemStatus: (req: Request | any, res: Response | any) => {
    try {
      const count = userModel.getUserCount();
      return res.json({ firstRun: count === 0 });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Database check failed' });
    }
  },

  setupAdmin: async (req: Request | any, res: Response | any) => {
    try {
      const count = userModel.getUserCount();
      if (count > 0) {
        return res.status(403).json({ error: 'Setup already completed. Master user exists.' });
      }

      const { username, password } = req.body;
      if (!username || !password || password.length < 6) {
        return res.status(400).json({ error: 'Invalid username or password must be >= 6 characters' });
      }

      // Hash password and create user
      const passwordHash = await bcrypt.hash(password, 10);
      userModel.createUser(username, passwordHash, 'ADMIN');

      return res.status(201).json({ message: 'Admin user created successfully' });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Failed to create admin user' });
    }
  },

  login: async (req: Request | any, res: Response | any) => {
    try {
      const { username, password } = req.body;
      if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
      }

      const user = userModel.getUserByUsername(username);
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      const match = await bcrypt.compare(password, user.password_hash);
      if (!match) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      // Generate JWT
      const token = jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        JWT_SECRET!,
        { expiresIn: '7d' }
      );

      // Set cookie configuration (HttpOnly for security)
      const isProduction = process.env.NODE_ENV === 'production';
      const cookieSecure = process.env.COOKIE_SECURE === 'true' || (isProduction && process.env.COOKIE_SECURE !== 'false');

      res.cookie('sonargate_auth', token, {
        httpOnly: true,
        secure: cookieSecure,
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
      });

      return res.json({
        message: 'Login successful',
        user: { id: user.id, username: user.username, role: user.role }
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Login failed' });
    }
  },

  logout: (_req: Request | any, res: Response | any) => {
    res.clearCookie('sonargate_auth');
    res.json({ message: 'Logged out' });
  },

  // Returns current authenticated user
  me: (req: Request | any, res: Response | any) => {
    res.json({ user: req.user });
  }
};

export default authController;
