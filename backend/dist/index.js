"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const path_1 = __importDefault(require("path"));
const schema_1 = require("./models/schema");
const authRoutes_1 = __importDefault(require("./routes/authRoutes"));
const settingsRoutes_1 = __importDefault(require("./routes/settingsRoutes"));
const ingestionRoutes_1 = __importDefault(require("./routes/ingestionRoutes"));
const telegramRoutes_1 = __importDefault(require("./routes/telegramRoutes"));
const fs_1 = __importDefault(require("fs"));
const ledgerModel_1 = __importDefault(require("./models/ledgerModel"));
const ingestionQueue_1 = __importDefault(require("./queue/ingestionQueue"));
const telegramService_1 = __importDefault(require("./services/telegramService"));
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3000;
// Middleware
app.use(express_1.default.json());
app.use((0, cookie_parser_1.default)());
app.use((0, cors_1.default)({
    origin: process.env.NODE_ENV === 'development' ? 'http://localhost:5173' : undefined,
    credentials: true
}));
// Initialize Local SQLite Database Schemas
console.log('[Init] Bootstrapping Database...');
(0, schema_1.initDatabase)();
console.log('[Init] Database ready.');
// Resume any stalled PENDING jobs from prior sessions
const pending = ledgerModel_1.default.getPendingJobs();
if (pending && pending.length > 0) {
    console.log(`[Queue] Resuming ${pending.length} stalled job(s)...`);
    const STAGING_DIR = path_1.default.resolve(__dirname, '../../staging');
    for (const job of pending) {
        const filePath = path_1.default.join(STAGING_DIR, `${job.id}.flac`);
        if (fs_1.default.existsSync(filePath)) {
            ingestionQueue_1.default.push({ jobId: job.id, filePath, source: job.source_type }).catch(console.error);
        }
        else {
            // Orphan recovery: if the actual .flac is gone (maybe from the old UUID bug), just mark FAILED.
            ledgerModel_1.default.updateJobStatus(job.id, 'FAILED', null, 'Orphaned job. File missing from staging volume.');
        }
    }
}
// API Routes
app.use('/api/auth', authRoutes_1.default);
app.use('/api/settings', settingsRoutes_1.default);
app.use('/api/ingest', ingestionRoutes_1.default);
app.use('/api/telegram', telegramRoutes_1.default);
// If in production, statically serve the built Vite frontend
if (process.env.NODE_ENV === 'production') {
    console.log('[Init] Production mode detected. Serving static frontend assets.');
    const distPath = path_1.default.join(__dirname, '../../frontend/dist');
    app.use(express_1.default.static(distPath));
    // Catch-all route to hand over routing to React Router
    app.get('*', (req, res) => {
        res.sendFile(path_1.default.join(distPath, 'index.html'));
    });
}
else {
    console.log('[Init] Development mode detected. Run Vite server on :5173 separately.');
}
// Start Server
(async () => {
    await telegramService_1.default.bootListener();
    app.listen(PORT, () => {
        console.log(`Sonargate Backend listening on port ${PORT}`);
    });
})();
