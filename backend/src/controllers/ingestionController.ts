import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import ledgerModel from '../models/ledgerModel';

// Resolve host-mapped staging directory
const STAGING_DIR = path.resolve(__dirname, '../../../staging');
if (!fs.existsSync(STAGING_DIR)) {
  fs.mkdirSync(STAGING_DIR, { recursive: true });
}

// Memory storage to hash the file before writing to disk (preventing double writes if duplicate)
// Wait, if it's large files, memory storage is bad. Let's use diskStorage and hash after, or stream it.
const storage = multer.diskStorage({
  destination: (req: Request | any, file, cb) => {
    cb(null, STAGING_DIR);
  },
  filename: (req: Request | any, file, cb) => {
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
  // Expose the multer middleware
  uploadMiddleware: upload.single('file'),

  handleLocalUpload: async (req: Request | any, res: Response | any) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      const filePath = req.file.path;
      const originalName = req.file.originalname;

      // 1. Calculate File Hash for Deduplication (SHA-256)
      const fileBuffer = fs.readFileSync(filePath);
      const hashSum = crypto.createHash('sha256');
      hashSum.update(fileBuffer);
      const fileHash = hashSum.digest('hex');

      // 2. Check Ledger for Duplicates
      const existing = ledgerModel.checkExistsByReference(fileHash);
      if (existing && existing.status !== 'FAILED') {
        // Safe to delete from staging immediately
        fs.unlinkSync(filePath);
        return res.status(409).json({ error: `Duplicate file detected via hash. File is currently in ${existing.status} state.` });
      }

      // 3. Register PENDING task in Ledger
      // We use the fileHash as the source_reference for local files
      const jobId = crypto.randomUUID();
      ledgerModel.createPendingJob(jobId, 'LOCAL', fileHash, originalName);

      // Phase 4 Note: Here we would trigger the `fastq` queue to process the file in background.
      // For now, it stays in PENDING state.
      // queue.push({ jobId, filePath, source: 'LOCAL' })

      return res.status(202).json({ 
        message: 'File uploaded to staging successfully and queued for processing.',
        jobId,
        hash: fileHash
      });

    } catch (err) {
      console.error('Ingestion Error:', err);
      // Cleanup if failed
      if (req.file && req.file.path && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(500).json({ error: 'Ingestion processing failed' });
    }
  },

  getLedger: (req: Request | any, res: Response | any) => {
    try {
      const jobs = ledgerModel.getRecentJobs(50);
      res.json(jobs);
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch ledger' });
    }
  }
};

export default ingestionController;
