import fastq from 'fastq';
import sanitize from 'sanitize-filename';
import path from 'path';
import fs from 'fs';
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
  source: 'LOCAL' | 'TELEGRAM';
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

    const tags = metadata.common;
    const settings = settingsModel.getAllSettings();
    const missingTagAction = settings['missing_tag_action'] || 'manual';
    const outputTemplate = settings['output_template'] || '/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac';

    // Extract tags
    let artist = tags.artist || tags.albumartist;
    let album = tags.album;
    let title = tags.title;
    let trackNo = tags.track.no ? String(tags.track.no).padStart(2, '0') : undefined;

    // 2. Handle Missing Tags
    if (!artist || !album || !title) {
      if (missingTagAction === 'manual') {
        // Halt and mark as ACTION_NEEDED
        ledgerModel.updateJobStatus(jobId, 'ACTION_NEEDED', null, 'Missing audio metadata (Artist, Album, or Title). Manual action required.');
        return; // Retain file in staging
      } else if (missingTagAction === 'quarantine') {
        artist = artist || 'Unknown Artist';
        album = album || 'Unknown Album';
        title = title || `Unknown Title - ${jobId.substring(0, 8)}`;
        trackNo = trackNo || '00';
      } else {
        throw new Error('Missing audio metadata and unhandled missing_tag_action.');
      }
    }

    // 3. Sanitize
    const safeArtist = sanitize(artist || 'Unknown Artist');
    const safeAlbum = sanitize(album || 'Unknown Album');
    const safeTitle = sanitize(title || 'Unknown Title');
    const safeTrack = sanitize(trackNo || '00');

    // 4. Resolve Template
    // E.g., /library/{{artist}}/{{album}}/{{track}} - {{title}}.flac
    let finalRelativePath = outputTemplate
      .replace('{{artist}}', safeArtist)
      .replace('{{album}}', safeAlbum)
      .replace('{{title}}', safeTitle)
      .replace('{{track}}', safeTrack);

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

    const finalAbsolutePath = getUniquePath(path.join(LIBRARY_DIR, finalRelativePath));
    const actualRelativePath = path.relative(LIBRARY_DIR, finalAbsolutePath);

    // 5. Build directory and Move
    const targetDir = path.dirname(finalAbsolutePath);
    await fs.promises.mkdir(targetDir, { recursive: true });
    
    // In node, cross-device copy/rename can fail if staging and library are on different drives in docker,
    // so we copy and unlink to be absolutely safe
    await fs.promises.copyFile(filePath, finalAbsolutePath);
    await fs.promises.unlink(filePath);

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
