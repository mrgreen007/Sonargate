"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireAuth = void 0;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const JWT_SECRET = process.env.JWT_SECRET || 'sonargate-unsafe-default-secret-please-change';
const requireAuth = (req, res, next) => {
    const token = req.cookies.sonargate_auth;
    if (!token) {
        return res.status(401).json({ error: 'Unauthorized. Please log in.' });
    }
    try {
        const decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
        req.user = decoded; // { id, username, role }
        next();
    }
    catch (error) {
        console.error('JWT Verification failed:', error.message);
        res.clearCookie('sonargate_auth');
        return res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
    }
};
exports.requireAuth = requireAuth;
