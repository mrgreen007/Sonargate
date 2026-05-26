import { Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import ledgerModel from '../models/ledgerModel';
import ingestionQueue from '../queue/ingestionQueue';
import telegramService from '../services/telegramService';
import flacapiService from '../services/flacapiService';

// Resolve host-mapped staging directory
const STAGING_DIR = path.resolve(__dirname, '../../../staging');
if (!fs.existsSync(STAGING_DIR)) {
  fs.mkdirSync(STAGING_DIR, { recursive: true });
}

// Map the core library path for ghost-record dedup checking
const LIBRARY_DIR = path.resolve(__dirname, '../../../library');

// Memory storage to hash the file before writing to disk (preventing double writes if duplicate)
// Wait, if it's large files, memory storage is bad. Let's use diskStorage and hash after, or stream it.
const storage = multer.diskStorage({
  destination: (_req: Request | any, _file, cb) => {
    cb(null, STAGING_DIR);
  },
  filename: (_req: Request | any, file, cb) => {
    // Generate temporary UUID for staging naming
    const tempId = crypto.randomUUID();
    cb(null, tempId + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage,
  limits: { fileSize: 500 * 1024 * 1024 } // 500MB limit for local high-res FLAC batches
});

const ingestionController = {
  // Expose the multer middleware for bulk uploads (up to 100 files)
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

        // 1. Calculate File Hash for Deduplication (SHA-256)
        const fileHash = await new Promise<string>((resolve, reject) => {
          const hashSum = crypto.createHash('sha256');
          const stream = fs.createReadStream(filePath);
          stream.on('data', chunk => hashSum.update(chunk));
          stream.on('end', () => resolve(hashSum.digest('hex')));
          stream.on('error', reject);
        });

        // 2. Check Ledger for Duplicates (Cross-Source)
        const existingByRef = ledgerModel.checkExistsByReference(fileHash);
        const existingByHash = ledgerModel.checkExistsByHash(fileHash);
        const existing = existingByRef || existingByHash;

        let isGhostRecord = false;
        
        if (existing && existing.status !== 'FAILED') {
          if (existing.status === 'COMPLETED' && existing.final_path) {
             const absolutePath = path.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
             if (!fs.existsSync(absolutePath)) {
                ledgerModel.deleteJob(existing.id);
                isGhostRecord = true;
             }
          }
          
          if (!isGhostRecord) {
             if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
             duplicateCount++;
             continue;
          }
        }

        // 3. Register PENDING task
        const jobId = path.parse(file.filename).name;
        ledgerModel.createPendingJob(jobId, 'LOCAL', fileHash, originalName, null, fileHash, file.size);
        jobIds.push(jobId);

        // 4. Push to Worker Queue
        ingestionQueue.push({ jobId, filePath, source: 'LOCAL' }).catch(err => {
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
      // Cleanup any remaining files if something crashed
      if (req.files) {
        (req.files as any[]).forEach(file => {
          if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        });
      }
      return res.status(500).json({ error: 'Bulk ingestion processing failed' });
    }
  },

  getTags: async (req: Request | any, res: Response | any) => {
    try {
      const { id } = req.params;
      const filePath = path.join(STAGING_DIR, `${id}.flac`);

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File not found in staging.' });
      }

      // Fetch job details to get original_filename for heuristics
      const job = ledgerModel.getJobById(id) as any;

      // Use music-metadata to dynamically read the tags easily
      const mm = await import('music-metadata');
      const metadata = await mm.parseFile(filePath);
      
      let artist = metadata.common.artist || metadata.common.albumartist || '';
      const album = metadata.common.album || '';
      let title = metadata.common.title || '';
      const track = metadata.common.track?.no ? String(metadata.common.track.no) : '';
      const year = metadata.common.year ? String(metadata.common.year) : '';
      const genre = metadata.common.genre?.length ? metadata.common.genre[0] : '';

      // Intelligent Pre-filling Heuristics:
      // If metadata is missing, attempt to extract Artist and Title from the original filename
      if ((!artist || !title) && job?.original_filename) {
        const cleanName = job.original_filename.replace(/\.flac$/i, '').trim();
        
        // Check for common "Artist - Title" pattern
        const parts = cleanName.split(' - ');
        if (parts.length >= 2) {
          if (!artist) artist = parts[0].trim();
          if (!title) title = parts.slice(1).join(' - ').trim();
        } else if (!title) {
          // Fallback: use whole clean filename as Title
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
      const filePath = path.join(STAGING_DIR, `${id}.flac`);

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File not found in staging.' });
      }

      // We must dynamically import metaflac-js since it's a commonjs module usually
      const Metaflac = (await import('metaflac-js')).default;
      const flac = new Metaflac(filePath);
      
      // Update Tags
      if (artist) flac.setTag(`ARTIST=${artist}`);
      if (album) flac.setTag(`ALBUM=${album}`);
      if (title) flac.setTag(`TITLE=${title}`);
      if (track) flac.setTag(`TRACKNUMBER=${track}`);
      if (year) flac.setTag(`DATE=${year}`);
      if (genre) flac.setTag(`GENRE=${genre}`);
      
      flac.save();

      // Reset ledger back to PENDING and requeue!
      ledgerModel.updateJobStatus(id, 'PENDING', null, null);
      
      ingestionQueue.push({ jobId: id, filePath, source: 'LOCAL' }).catch(err => {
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
      
      // Verify COMPLETED entries still have files on disk
      for (const job of jobs as any[]) {
        if (job.status === 'COMPLETED' && job.final_path) {
          const absolutePath = path.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
          if (!fs.existsSync(absolutePath)) {
            ledgerModel.updateJobStatus(job.id, 'MISSING', job.final_path, 'File deleted from library');
            job.status = 'MISSING';
            job.error_reason = 'File deleted from library';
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
      
      // Get internal fastq state for "Sync in progress" logic
      const queueLength = (ingestionQueue as any).length();
      const queueRunning = (ingestionQueue as any).running();
      
      const activeDownloads = flacapiService.getProgressMap();

      res.json({
        ...ledgerStats,
        activeSyncCount,
        downloadProgress,
        activeDownloads,
        queue: {
          length: queueLength,
          running: queueRunning
        }
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to fetch stats: ' + err.message });
    }
  },

  deleteLedgerEntry: (req: Request | any, res: Response | any) => {
    try {
      const { id } = req.params;
      
      // Look up the entry first to find associated files
      const job = ledgerModel.getRecentJobs(1000).find((j: any) => j.id === id) as any;
      if (!job) {
        return res.status(404).json({ error: 'Ledger entry not found.' });
      }

      const filesDeleted: string[] = [];

      // Delete library file if it exists
      if (job.final_path) {
        const libPath = path.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
        if (fs.existsSync(libPath)) {
          fs.unlinkSync(libPath);
          filesDeleted.push('library');
          
          // Clean up empty parent directories
          try {
            let dir = path.dirname(libPath);
            while (dir !== LIBRARY_DIR) {
              const contents = fs.readdirSync(dir);
              if (contents.length === 0) {
                fs.rmdirSync(dir);
                dir = path.dirname(dir);
              } else { break; }
            }
          } catch(_e) { /* ignore cleanup error */ }
        }
      }

      // Delete staging file if it exists
      const stagingPath = path.join(STAGING_DIR, `${id}.flac`);
      if (fs.existsSync(stagingPath)) {
        fs.unlinkSync(stagingPath);
        filesDeleted.push('staging');
      }

      // Delete the ledger entry
      ledgerModel.deleteJob(id);

      res.json({ 
        message: `Entry deleted.${filesDeleted.length > 0 ? ` Removed files from: ${filesDeleted.join(', ')}` : ''}` 
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete entry: ' + err.message });
    }
  }
};

export default ingestionController;
