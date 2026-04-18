import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'sonargate-unsafe-default-secret-please-change';

const requireAuth = (req: Request | any, res: Response | any, next: NextFunction | any) => {
  const token = req.cookies.sonargate_auth;

  if (!token) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // { id, username, role }
    next();
  } catch (error: any) {
    console.error('JWT Verification failed:', error.message);
    res.clearCookie('sonargate_auth');
    return res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
  }
};

export {  requireAuth  };
