import fastq from 'fastq';
import sanitize from 'sanitize-filename';
import path from 'path';
import fs from 'fs';
import { exec } from 'child_process';
import ledgerModel from '../models/ledgerModel';
import settingsModel from '../models/settingsModel';
import * as mm from 'music-metadata';

// Configurable Queue Concurrency
const QUEUE_CONCURRENCY = 1;

// Base library directory mapping
const LIBRARY_DIR = path.resolve(__dirname, '../../../library');

if (!fs.existsSync(LIBRARY_DIR)) {
  fs.mkdirSync(LIBRARY_DIR, { recursive: true });
}

interface IngestionTask {
  jobId: string;
  filePath: string;
  source: 'LOCAL' | 'TELEGRAM' | 'FLACAPI';
}

const getUniquePath = (basePath: string): string => {
  if (!fs.existsSync(basePath)) return basePath;
  
  const ext = path.extname(basePath);
  const base = basePath.slice(0, -ext.length);
  let counter = 1;
  
  while (fs.existsSync(`${base} (${counter})${ext}`)) {
    counter++;
  }
  
  return `${base} (${counter})${ext}`;
};

const worker = async (task: IngestionTask): Promise<void> => {
  const { jobId, filePath, source: _source } = task;
  
  try {
    const job = ledgerModel.getJobById(jobId) as any;
    if (!job) throw new Error(`Job ${jobId} not found in ledger`);
    const originalFilename = job.original_filename;

    // 1. Validate and Parse Metadata
    let metadata;
    try {
      metadata = await mm.parseFile(filePath, { duration: true });
    } catch (parseError) {
      throw new Error(`File validation failed: ${(parseError as Error).message}`);
    }

    if (!metadata.format || !metadata.format.container) {
      throw new Error('Invalid audio file format');
    }

    let currentFilePath = filePath;

    // Check if it's m4a/ALAC and convert
    if (path.extname(currentFilePath).toLowerCase() === '.m4a') {
      if (metadata.format.codec !== 'ALAC') {
        throw new Error(`m4a file is not ALAC (true lossless). Codec found: ${metadata.format.codec}. Only lossless audio is allowed.`);
      }
      
      console.log(`[Worker] Converting ALAC m4a to FLAC: ${currentFilePath}`);
      const flacPath = currentFilePath.replace(/\.m4a$/i, '.flac');
      
      await new Promise((resolve, reject) => {
        exec(`ffmpeg -y -i "${currentFilePath}" -acodec flac "${flacPath}"`, (err: any) => {
          if (err) reject(err);
          else resolve(null);
        });
      });
      
      if (fs.existsSync(currentFilePath)) fs.unlinkSync(currentFilePath);
      currentFilePath = flacPath;
      
      // Re-parse metadata from the new FLAC file since ffmpeg copied it
      metadata = await mm.parseFile(currentFilePath, { duration: true });
    }

    const tags = metadata.common;
    const format = metadata.format;
    const settings = settingsModel.getAllSettings();
    const missingTagAction = settings['missing_tag_action'] || 'manual';
    const validationMode = settings['validation_mode'] || 'strict';
    const outputTemplate = settings['output_template'] || '/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac';

    // 1.5 Rigorous Validation (if enabled)
    if (validationMode === 'strict') {
       if (!format.bitrate || !format.sampleRate) {
          throw new Error('Strict Validation Failed: File appears corrupt or is not a high-fidelity FLAC stream.');
       }
    }

    // Extract tags
    let artist = tags.artist || tags.albumartist;
    let album = tags.album;
    let title = tags.title;
    let trackNo = tags.track.no ? String(tags.track.no).padStart(2, '0') : undefined;

    // 2. Handle Missing Tags
    if (!artist || !album || !title) {
      if (missingTagAction === 'manual') {
        // Halt and mark as ACTION_NEEDED for the Tag Editor
        ledgerModel.updateJobStatus(jobId, 'ACTION_NEEDED', null, 'Missing audio metadata (Artist, Album, or Title). Manual action required.');
        return; // Retain file in staging
      } else if (missingTagAction === 'use_filename') {
        const baseName = path.parse(originalFilename).name;
        // Simple "Artist - Title" parser fallback
        if (baseName.includes(' - ')) {
          const parts = baseName.split(' - ');
          artist = artist || parts[0].trim();
          title = title || parts[1].trim();
          album = album || 'Unknown Album';
        } else {
          artist = artist || 'Unknown Artist';
          title = title || baseName;
          album = album || 'Unknown Album';
        }
        trackNo = trackNo || '00';
      } else if (missingTagAction === 'quarantine') {
        artist = artist || 'Unknown Artist';
        album = album || 'Unknown Album';
        title = title || `Unknown Title - ${jobId.substring(0, 8)}`;
        trackNo = trackNo || '00';
      } else if (missingTagAction === 'reject') {
        console.log(`[Worker] Rejecting job ${jobId} due to missing metadata.`);
        if (fs.existsSync(currentFilePath)) fs.unlinkSync(currentFilePath);
        ledgerModel.updateJobStatus(jobId, 'FAILED', null, 'Rejected: Missing essential metadata (Artist, Album, or Title)');
        return;
      } else {
        throw new Error('Missing audio metadata and unhandled missing_tag_action.');
      }
    }

    // 3. Sanitize
    const safeArtist = sanitize(artist || 'Unknown Artist');
    const safeAlbum = sanitize(album || 'Unknown Album');
    const safeTitle = sanitize(title || 'Unknown Title');
    const safeTrack = sanitize(trackNo || '00');

    // 4. Resolve Template (Case-Insensitive Replacement)
    let finalRelativePath = outputTemplate
      .replace(/{{artist}}/i, safeArtist)
      .replace(/{{album}}/i, safeAlbum)
      .replace(/{{title}}/i, safeTitle)
      .replace(/{{track}}/i, safeTrack);

    // Strip leading "/library/" if present since we append to LIBRARY_DIR
    if (finalRelativePath.startsWith('/library/')) {
        finalRelativePath = finalRelativePath.substring('/library/'.length);
    }
    // Also remove leading slash if it exists
    if (finalRelativePath.startsWith('/')) {
        finalRelativePath = finalRelativePath.substring(1);
    }

    // Ensure extension is .flac correctly
    if (!finalRelativePath.toLowerCase().endsWith('.flac')) {
        finalRelativePath += '.flac';
    }

    // 5. Final Move to Library (Cross-device safe for SSD -> HDD scenarios)
    const destinationPath = getUniquePath(path.join(LIBRARY_DIR, finalRelativePath));
    const actualRelativePath = path.relative(LIBRARY_DIR, destinationPath);
    const destDir = path.dirname(destinationPath);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    
    try {
      await fs.promises.rename(currentFilePath, destinationPath);
    } catch (err: any) {
      if (err.code === 'EXDEV') {
        console.log(`[Worker] Cross-device move detected. Copying file...`);
        await fs.promises.copyFile(currentFilePath, destinationPath);
        await fs.promises.unlink(currentFilePath);
      } else {
        throw err;
      }
    }

    // 6. Complete Job
    ledgerModel.updateJobStatus(jobId, 'COMPLETED', `/library/${actualRelativePath.replace(/\\/g, '/')}`, null);

  } catch (err: any) {
    console.error(`Ingestion Queue Error (Job ${jobId}):`, err);
    // Move to failed status
    ledgerModel.updateJobStatus(jobId, 'FAILED', null, err.message || 'Unknown error');
  }
};

const ingestionQueue: fastq.queueAsPromised<IngestionTask> = fastq.promise(worker, QUEUE_CONCURRENCY);

export default ingestionQueue;
