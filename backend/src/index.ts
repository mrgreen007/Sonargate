import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { initDatabase } from './models/schema';
import authRoutes from './routes/authRoutes';
import settingsRoutes from './routes/settingsRoutes';
import ingestionRoutes from './routes/ingestionRoutes';
import telegramRoutes from './routes/telegramRoutes';
import flacapiRoutes from './routes/flacapiRoutes';
import flacapiService from './services/flacapiService';
import libraryScannerService from './services/libraryScannerService';
import fs from 'fs';
import ledgerModel from './models/ledgerModel';
import ingestionQueue from './queue/ingestionQueue';
import telegramService from './services/telegramService';
import { LIBRARY_DIR, STAGING_DIR, ensureAppDirectories, fromLibraryDbPath } from './utils/paths';

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(cookieParser());
app.use(cors({
  origin: process.env.NODE_ENV === 'development' ? 'http://localhost:5173' : undefined,
  credentials: true
}));

// Initialize Local SQLite Database Schemas
console.log('[Init] Bootstrapping Database...');
ensureAppDirectories();
initDatabase();
ledgerModel.backfillFileSizes(LIBRARY_DIR);
ledgerModel.cleanupGhostRecords(LIBRARY_DIR);
console.log('[Init] Database ready.');

// Clean up any interrupted non-Flacapi DOWNLOADING jobs from prior sessions (e.g. mid-Telegram download crash)
const interruptedDownloads = ledgerModel.getInterruptedNonFlacapiDownloads();
if (interruptedDownloads.length > 0) {
  console.log(`[Init] Cleaning up ${interruptedDownloads.length} interrupted download(s) from previous session...`);
  for (const job of interruptedDownloads) {
    for (const ext of ['.flac', '.m4a']) {
      const partialPath = path.join(STAGING_DIR, `${job.id}${ext}`);
      if (fs.existsSync(partialPath)) {
        try { fs.unlinkSync(partialPath); } catch { /* ignore */ }
      }
    }
    ledgerModel.deleteJob(job.id);
  }
}

// Resume any stalled PENDING jobs from prior sessions
const pending = ledgerModel.getPendingJobs();
if (pending && pending.length > 0) {
  console.log(`[Queue] Resuming ${pending.length} stalled job(s)...`);
  for (const job of pending) {
    const libraryPath = job.final_path ? fromLibraryDbPath(job.final_path) : null;
    const stagingFlac = path.join(STAGING_DIR, `${job.id}.flac`);
    const stagingM4a = path.join(STAGING_DIR, `${job.id}.m4a`);
    const resolvedPath =
      (libraryPath && fs.existsSync(libraryPath) ? libraryPath : null) ||
      (fs.existsSync(stagingFlac) ? stagingFlac : null) ||
      (fs.existsSync(stagingM4a) ? stagingM4a : null);

    if (resolvedPath) {
      ingestionQueue.push({ jobId: job.id, filePath: resolvedPath, source: job.source_type as any }).catch(console.error);
    } else {
      ledgerModel.updateJobStatus(job.id, 'FAILED', null, 'Orphaned job. File missing from staging volume.');
    }
  }
}

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/ingest', ingestionRoutes);
app.use('/api/telegram', telegramRoutes);
app.use('/api/flacapi', flacapiRoutes);

// If in production, statically serve the built Vite frontend
if (process.env.NODE_ENV === 'production') {
  console.log('[Init] Production mode detected. Serving static frontend assets.');
  const distPath = path.join(__dirname, '../../frontend/dist');
  app.use(express.static(distPath));

  // Catch-all route to hand over routing to React Router
  app.get(/.*/, (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
} else {
  console.log('[Init] Development mode detected. Run Vite server on :5173 separately.');
}

// Start Server
(async () => {
  // Back-feed existing library files into ledger in background (non-blocking)
  libraryScannerService.scanLibrary({ refresh: false }).catch(err => {
    console.error('[Library Back-Feed] Background scan failed:', err);
  });

  // Boot Telegram in background (non-blocking)
  telegramService.bootListener().catch(err => {
    console.error('[Telegram Boot] Delayed connection failed:', err);
  });

  // Start Flacapi background polling
  flacapiService.startPolling();

  app.listen(PORT, () => {
    console.log(`Sonargate Backend listening on port ${PORT}`);
  });
})();
