"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const bcrypt_1 = __importDefault(require("bcrypt"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const userModel_1 = __importDefault(require("../models/userModel"));
const JWT_SECRET = process.env.JWT_SECRET || 'sonargate-unsafe-default-secret-please-change';
const authController = {
    // Check if the system has 0 users (triggers React First-Run Setup)
    getSystemStatus: (req, res) => {
        try {
            const count = userModel_1.default.getUserCount();
            return res.json({ firstRun: count === 0 });
        }
        catch (error) {
            console.error(error);
            return res.status(500).json({ error: 'Database check failed' });
        }
    },
    setupAdmin: async (req, res) => {
        try {
            const count = userModel_1.default.getUserCount();
            if (count > 0) {
                return res.status(403).json({ error: 'Setup already completed. Master user exists.' });
            }
            const { username, password } = req.body;
            if (!username || !password || password.length < 6) {
                return res.status(400).json({ error: 'Invalid username or password must be >= 6 characters' });
            }
            // Hash password and create user
            const passwordHash = await bcrypt_1.default.hash(password, 10);
            userModel_1.default.createUser(username, passwordHash, 'ADMIN');
            return res.status(201).json({ message: 'Admin user created successfully' });
        }
        catch (error) {
            console.error(error);
            return res.status(500).json({ error: 'Failed to create admin user' });
        }
    },
    login: async (req, res) => {
        try {
            const { username, password } = req.body;
            if (!username || !password) {
                return res.status(400).json({ error: 'Username and password required' });
            }
            const user = userModel_1.default.getUserByUsername(username);
            if (!user) {
                return res.status(401).json({ error: 'Invalid credentials' });
            }
            const match = await bcrypt_1.default.compare(password, user.password_hash);
            if (!match) {
                return res.status(401).json({ error: 'Invalid credentials' });
            }
            // Generate JWT
            const token = jsonwebtoken_1.default.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
            // Set cookie configuration (HttpOnly for security)
            res.cookie('sonargate_auth', token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                sameSite: 'strict',
                maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
            });
            return res.json({
                message: 'Login successful',
                user: { id: user.id, username: user.username, role: user.role }
            });
        }
        catch (error) {
            console.error(error);
            return res.status(500).json({ error: 'Login failed' });
        }
    },
    logout: (req, res) => {
        res.clearCookie('sonargate_auth');
        res.json({ message: 'Logged out' });
    },
    // Returns current authenticated user
    me: (req, res) => {
        res.json({ user: req.user });
    }
};
exports.default = authController;
