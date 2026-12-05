import { Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import ledgerModel from '../models/ledgerModel';
import ingestionQueue from '../queue/ingestionQueue';
import telegramService from '../services/telegramService';
import flacapiService from '../services/flacapiService';
import dedupService from '../services/dedupService';
import libraryScannerService from '../services/libraryScannerService';
import manifestService from '../services/manifestService';
import { computeFileSha256, extractFlacMetadata, writeFlacTags } from '../utils/flacTagger';
import {
  STAGING_DIR,
  ensureAppDirectories,
  fromLibraryDbPath,
  pruneEmptyParentDirs
} from '../utils/paths';

ensureAppDirectories();

const storage = multer.diskStorage({
  destination: (_req: Request | any, _file, cb) => {
    cb(null, STAGING_DIR);
  },
  filename: (_req: Request | any, file, cb) => {
    const tempId = crypto.randomUUID();
    cb(null, tempId + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 } // 500MB limit for local high-res FLAC batches
});

const resolveJobAudioPath = (jobId: string, job?: any): string | null => {
  if (job?.final_path) {
    const libPath = fromLibraryDbPath(job.final_path);
    if (fs.existsSync(libPath)) return libPath;
  }

  for (const ext of ['.flac', '.m4a']) {
    const stagingCandidate = path.join(STAGING_DIR, `${jobId}${ext}`);
    if (fs.existsSync(stagingCandidate)) return stagingCandidate;
  }

  return null;
};

const ingestionController = {
  uploadMiddleware: upload.array('files', 100),

  handleLocalUpload: async (req: Request | any, res: Response | any) => {
    try {
      const files = req.files as Express.Multer.File[];
      if (!files || files.length === 0) {
        return res.status(400).json({ error: 'No files uploaded' });
      }

      let queuedCount = 0;
      let duplicateCount = 0;
      const jobIds: string[] = [];

      for (const file of files) {
        const filePath = file.path;
        const originalName = file.originalname;

        // 1. Calculate File Hash & extract audio_md5 if FLAC
        const fileHash = await computeFileSha256(filePath);
        let audioMd5: string | null = null;
        let isrc: string | null = null;

        if (path.extname(filePath).toLowerCase() === '.flac') {
          try {
            const parsed = await extractFlacMetadata(filePath);
            audioMd5 = parsed.audioMd5;
            isrc = parsed.isrc;
          } catch {
            // Queue worker will surface validation errors cleanly
          }
        }

        // 2. Check Exact Binary / PCM Duplicates (Cross-Source + Ghost Self-Healing)
        const exactMatch = dedupService.checkExactBinaryDuplicate(fileHash, audioMd5);
        if (exactMatch) {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          duplicateCount++;
          continue;
        }

        // 3. Register PENDING task
        const jobId = path.parse(file.filename).name;
        ledgerModel.createPendingJob(jobId, 'LOCAL', fileHash, originalName, null, fileHash, file.size, isrc);
        jobIds.push(jobId);

        // 4. Push to Worker Queue
        ingestionQueue.push({ jobId, filePath, source: 'LOCAL' }).catch((err) => {
          console.error(`Queue Push Error for Job ${jobId}:`, err);
        });

        queuedCount++;
      }

      return res.status(202).json({
        message: `Bulk ingestion complete. Queued: ${queuedCount}, Skipped duplicates: ${duplicateCount}.`,
        queuedCount,
        duplicateCount,
        jobIds
      });
    } catch (err) {
      console.error('Bulk Ingestion Error:', err);
      if (req.files) {
        (req.files as any[]).forEach((file) => {
          if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        });
      }
      return res.status(500).json({ error: 'Bulk ingestion processing failed' });
    }
  },

  getTags: async (req: Request | any, res: Response | any) => {
    try {
      const { id } = req.params;
      const job = ledgerModel.getJobById(id) as any;
      const filePath = resolveJobAudioPath(id, job);

      if (!filePath) {
        return res.status(404).json({ error: 'Audio file not found in staging or library.' });
      }

      const mm = await import('music-metadata');
      const metadata = await mm.parseFile(filePath);

      let artist = metadata.common.artist || metadata.common.albumartist || '';
      const album = metadata.common.album || '';
      let title = metadata.common.title || '';
      const track = metadata.common.track?.no ? String(metadata.common.track.no) : '';
      const year = metadata.common.year ? String(metadata.common.year) : '';
      const genre = metadata.common.genre?.length ? metadata.common.genre[0] : '';

      // Intelligent Pre-filling Heuristics from original filename
      if ((!artist || !title) && job?.original_filename) {
        const cleanName = job.original_filename.replace(/\.(flac|m4a)$/i, '').trim();
        const parts = cleanName.split(' - ');
        if (parts.length >= 2) {
          if (!artist) artist = parts[0].trim();
          if (!title) title = parts.slice(1).join(' - ').trim();
        } else if (!title) {
          title = cleanName;
        }
      }

      return res.json({ artist, album, title, track, year, genre });
    } catch (_err) {
      return res.status(500).json({ error: 'Failed to read tags' });
    }
  },

  updateTags: async (req: Request | any, res: Response | any) => {
    try {
      const { id } = req.params;
      const { artist, album, title, track, year, genre } = req.body;
      const job = ledgerModel.getJobById(id) as any;
      const filePath = resolveJobAudioPath(id, job);

      if (!filePath) {
        return res.status(404).json({ error: 'Audio file not found in staging or library.' });
      }

      await writeFlacTags(filePath, { artist, album, title, track, year, genre });

      // Recalculate hash, size, and parsed metadata so ledger stays accurate after tag mutation
      const contentHash = await computeFileSha256(filePath);
      const stats = fs.statSync(filePath);
      const parsed = await extractFlacMetadata(filePath);

      ledgerModel.updateContentMetadata(id, {
        contentHash,
        audioMd5: parsed.audioMd5,
        isrc: parsed.isrc,
        fileSize: stats.size,
        artist: parsed.artist,
        album: parsed.album,
        title: parsed.title,
        track: parsed.track,
        duration: parsed.duration,
        sampleRate: parsed.sampleRate,
        bitsPerSample: parsed.bitsPerSample
      });

      // Reset ledger back to PENDING (keep final_path if file is already in library) and requeue
      ledgerModel.updateJobStatus(id, 'PENDING', job?.final_path || null, null);

      ingestionQueue.push({ jobId: id, filePath, source: (job?.source_type as any) || 'LOCAL' }).catch((err) => {
        console.error(`Queue Push Error for Job ${id}:`, err);
      });

      return res.json({ message: 'Tags updated successfully and file re-queued.' });
    } catch (err: any) {
      console.error(err);
      return res.status(500).json({ error: 'Failed to update tags: ' + err.message });
    }
  },

  getLedger: (req: Request | any, res: Response | any) => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const status = req.query.status as string;
      const source = req.query.source as string;
      const search = req.query.search as string;

      const offset = (page - 1) * limit;

      const jobs = ledgerModel.getFilteredJobs(limit, offset, status, source, search);
      const totalCount = ledgerModel.getFilteredJobsCount(status, source, search);

      // Verify COMPLETED / ACTION_NEEDED entries with library paths still exist on disk (skip while scanner is moving files)
      if (!libraryScannerService.getScanStatus().isScanning) {
        for (const job of jobs as any[]) {
          if ((job.status === 'COMPLETED' || job.status === 'ACTION_NEEDED') && job.final_path) {
            const absolutePath = fromLibraryDbPath(job.final_path);
            if (!fs.existsSync(absolutePath)) {
              ledgerModel.updateJobStatus(job.id, 'MISSING', job.final_path, 'File deleted from library');
              job.status = 'MISSING';
              job.error_reason = 'File deleted from library';
            }
          }
        }
      }

      res.json({
        jobs,
        pagination: {
          currentPage: page,
          limit,
          totalCount,
          totalPages: Math.ceil(totalCount / limit)
        }
      });
    } catch (_err) {
      res.status(500).json({ error: 'Failed to fetch ledger' });
    }
  },

  getStats: (_req: Request | any, res: Response | any) => {
    try {
      const ledgerStats = ledgerModel.getSystemStats();

      const tgSyncCount = telegramService.getActiveSyncCount();
      const flacapiSyncCount = flacapiService.getActiveSyncCount();
      const activeSyncCount = tgSyncCount + flacapiSyncCount;

      const tgProgress = telegramService.getDownloadProgress();
      const flacapiProgress = flacapiService.getDownloadProgress();

      let downloadProgress = 0;
      let activeCount = 0;

      if (tgSyncCount > 0 || tgProgress > 0) {
        downloadProgress += tgProgress;
        activeCount++;
      }
      if (flacapiSyncCount > 0 || flacapiProgress > 0) {
        downloadProgress += flacapiProgress;
        activeCount++;
      }
      if (activeCount > 0) {
        downloadProgress = Math.round(downloadProgress / activeCount);
      }

      const queueLength = (ingestionQueue as any).length();
      const queueRunning = (ingestionQueue as any).running();
      const activeDownloads = flacapiService.getProgressMap();
      const libraryScan = libraryScannerService.getScanStatus();

      res.json({
        ...ledgerStats,
        activeSyncCount,
        downloadProgress,
        activeDownloads,
        libraryScan,
        queue: {
          length: queueLength,
          running: queueRunning
        }
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to fetch stats: ' + err.message });
    }
  },

  scanLibrary: (req: Request | any, res: Response | any) => {
    try {
      const refresh = req.query.refresh === 'true' || req.body?.refresh === true;
      const currentStatus = libraryScannerService.getScanStatus();

      if (currentStatus.isScanning) {
        return res.status(409).json({
          error: 'Library scan already in progress.',
          libraryScan: currentStatus
        });
      }

      libraryScannerService.scanLibrary({ refresh }).catch((err) => {
        console.error('[Controller] Library scan error:', err);
      });

      return res.status(202).json({
        message: refresh ? 'Full library refresh started in background.' : 'Library scan started in background.',
        libraryScan: libraryScannerService.getScanStatus()
      });
    } catch (err: any) {
      return res.status(500).json({ error: 'Failed to start library scan: ' + err.message });
    }
  },

  deleteLedgerEntry: (req: Request | any, res: Response | any) => {
    try {
      const { id } = req.params;
      const job = ledgerModel.getJobById(id) as any;
      if (!job) {
        return res.status(404).json({ error: 'Ledger entry not found.' });
      }

      const filesDeleted: string[] = [];

      if (job.final_path) {
        const libPath = fromLibraryDbPath(job.final_path);
        if (fs.existsSync(libPath)) {
          fs.unlinkSync(libPath);
          filesDeleted.push('library');
          pruneEmptyParentDirs(libPath);
        }
      }

      for (const ext of ['.flac', '.m4a']) {
        const stagingPath = path.join(STAGING_DIR, `${id}${ext}`);
        if (fs.existsSync(stagingPath)) {
          fs.unlinkSync(stagingPath);
          filesDeleted.push('staging');
        }
      }

      if (job.source_type === 'FLACAPI') {
        void flacapiService.cancelAndClearItem(job);
      }

      ledgerModel.deleteJob(id);
      manifestService.compactFromLedgerRows(ledgerModel.getCompletedEntries());

      res.json({
        message: `Entry deleted.${filesDeleted.length > 0 ? ` Removed files from: ${filesDeleted.join(', ')}` : ''}`
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete entry: ' + err.message });
    }
  }
};

export default ingestionController;
