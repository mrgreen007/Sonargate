import fastq from 'fastq';
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import ledgerModel from '../models/ledgerModel';
import settingsModel from '../models/settingsModel';
import metadataEnrichmentService from '../services/metadataEnrichmentService';
import dedupService, { moveFileCrossDeviceSafe } from '../services/dedupService';
import manifestService from '../services/manifestService';
import { computeFileSha256, extractFlacMetadata, writeFlacTags } from '../utils/flacTagger';
import {
  LIBRARY_DIR,
  buildLibraryRelativePath,
  ensureAppDirectories,
  fromLibraryDbPath,
  pruneEmptyParentDirs,
  toLibraryDbPath
} from '../utils/paths';

const QUEUE_CONCURRENCY = 1;

ensureAppDirectories();

interface IngestionTask {
  jobId: string;
  filePath: string;
  source: 'LOCAL' | 'TELEGRAM' | 'FLACAPI' | 'LIBRARY';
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
  const { jobId, filePath } = task;

  try {
    const job = ledgerModel.getJobById(jobId) as any;
    if (!job) throw new Error(`Job ${jobId} not found in ledger`);
    const originalFilename = job.original_filename;
    const isAlreadyInLibrary = path.resolve(filePath).startsWith(path.resolve(LIBRARY_DIR) + path.sep);

    // 1. Validate and Parse Metadata
    let parsed;
    try {
      parsed = await extractFlacMetadata(filePath);
    } catch (parseError) {
      throw new Error(`File validation failed: ${(parseError as Error).message}`);
    }

    if (!parsed.container) {
      throw new Error('Invalid audio file format');
    }

    let currentFilePath = filePath;

    // Convert ALAC .m4a to .flac and recompute metadata/hash
    if (path.extname(currentFilePath).toLowerCase() === '.m4a') {
      if (parsed.codec !== 'ALAC') {
        throw new Error(`m4a file is not ALAC (true lossless). Codec found: ${parsed.codec}. Only lossless audio is allowed.`);
      }

      console.log(`[Worker] Converting ALAC m4a to FLAC: ${currentFilePath}`);
      const flacPath = currentFilePath.replace(/\.m4a$/i, '.flac');

      await new Promise((resolve, reject) => {
        execFile('ffmpeg', ['-y', '-i', currentFilePath, '-acodec', 'flac', flacPath], (err: any) => {
          if (err) reject(err);
          else resolve(null);
        });
      });

      if (fs.existsSync(currentFilePath)) fs.unlinkSync(currentFilePath);
      currentFilePath = flacPath;
      parsed = await extractFlacMetadata(currentFilePath);
    }

    const settings = settingsModel.getAllSettings();
    const missingTagAction = settings['missing_tag_action'] || 'manual';
    const validationMode = settings['validation_mode'] || 'strict';

    // 1.5 Rigorous Validation (if enabled)
    if (validationMode === 'strict') {
      if (!parsed.bitrate || !parsed.sampleRate) {
        throw new Error('Strict Validation Failed: File appears corrupt or is not a high-fidelity FLAC stream.');
      }
    }

    // 2. Online Metadata Enrichment & Cover Art (if tags or cover missing)
    if (!parsed.artist || !parsed.album || !parsed.title || !parsed.hasPicture) {
      const enriched = await metadataEnrichmentService.resolveMetadata(currentFilePath, parsed, originalFilename);
      if (enriched.tagsChanged && (enriched.complete || enriched.coverBuffer)) {
        await writeFlacTags(
          currentFilePath,
          {
            artist: enriched.artist,
            album: enriched.album,
            title: enriched.title,
            track: enriched.track,
            year: enriched.year,
            genre: enriched.genre,
            isrc: enriched.isrc
          },
          enriched.coverBuffer
        );
        parsed = await extractFlacMetadata(currentFilePath);
      }
    }

    let artist = parsed.artist;
    let album = parsed.album;
    let title = parsed.title;
    let trackNo = parsed.track;

    // 3. Handle Still-Missing Required Tags
    if (!artist || !album || !title) {
      if (missingTagAction === 'manual') {
        const contentHash = await computeFileSha256(currentFilePath);
        const stats = fs.statSync(currentFilePath);
        ledgerModel.completeJob(
          jobId,
          'ACTION_NEEDED',
          isAlreadyInLibrary ? toLibraryDbPath(currentFilePath) : null,
          'Missing audio metadata (Artist, Album, or Title). Manual action required.',
          {
            contentHash,
            audioMd5: parsed.audioMd5,
            isrc: parsed.isrc,
            fileSize: stats.size,
            artist,
            album,
            title,
            track: trackNo,
            duration: parsed.duration,
            sampleRate: parsed.sampleRate,
            bitsPerSample: parsed.bitsPerSample
          }
        );
        return;
      } else if (missingTagAction === 'use_filename') {
        const baseName = path.parse(originalFilename).name;
        if (baseName.includes(' - ')) {
          const parts = baseName.split(' - ');
          artist = artist || parts[0].trim();
          title = title || parts.slice(1).join(' - ').trim();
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
        if (fs.existsSync(currentFilePath)) {
          fs.unlinkSync(currentFilePath);
          if (isAlreadyInLibrary) pruneEmptyParentDirs(currentFilePath);
        }
        ledgerModel.updateJobStatus(jobId, 'FAILED', null, 'Rejected: Missing essential metadata (Artist, Album, or Title)');
        return;
      } else {
        throw new Error('Missing audio metadata and unhandled missing_tag_action.');
      }
    }

    // 4. Compute Fresh Content Hash & File Size (post-conversion / post-tagging)
    const contentHash = await computeFileSha256(currentFilePath);
    const fileStats = fs.statSync(currentFilePath);

    // 5. Build Hardcoded Canonical Path: {Artist}/{Album}/{Track} - {Title}.flac
    const finalRelativePath = buildLibraryRelativePath(artist, album, trackNo, title);
    const canonicalDestPath = path.join(LIBRARY_DIR, finalRelativePath);
    const canonicalDbPath = toLibraryDbPath(canonicalDestPath);

    // 6. Multi-Tier Deduplication & Quality Upgrade Evaluation
    const decision = await dedupService.evaluateCandidateForLibrary({
      jobId,
      currentFilePath,
      contentHash,
      audioMd5: parsed.audioMd5,
      isrc: parsed.isrc,
      artist,
      album,
      title,
      duration: parsed.duration,
      sampleRate: parsed.sampleRate,
      bitsPerSample: parsed.bitsPerSample,
      targetDbPath: canonicalDbPath
    });

    if (decision.action === 'SKIP_DUPLICATE') {
      console.log(`[Worker] Skipping duplicate job ${jobId}: ${decision.reason}`);
      if (fs.existsSync(currentFilePath)) {
        fs.unlinkSync(currentFilePath);
        if (isAlreadyInLibrary) pruneEmptyParentDirs(currentFilePath);
      }
      if (isAlreadyInLibrary) {
        ledgerModel.deleteJob(jobId);
      } else {
        ledgerModel.updateJobStatus(jobId, 'FAILED', null, decision.reason);
      }
      return;
    }

    let destinationPath = canonicalDestPath;
    let replaceJobId: string | undefined;
    let bumpTimestamp = false;
    let oldPathToDeleteAfterMove: string | undefined;

    if (decision.action === 'UPGRADE_REPLACE') {
      console.log(`[Worker] Upgrading existing lower-quality track with job ${jobId}`);
      replaceJobId = decision.existingRow?.id;
      bumpTimestamp = true;

      const oldPath = decision.existingDiskPath || (decision.existingRow?.final_path ? fromLibraryDbPath(decision.existingRow.final_path) : undefined);
      if (oldPath && path.resolve(oldPath) !== path.resolve(currentFilePath)) {
        oldPathToDeleteAfterMove = oldPath;
      }
    } else {
      // PROCEED: Only disambiguate if another distinct file is already at canonicalDestPath
      if (path.resolve(currentFilePath) !== path.resolve(canonicalDestPath)) {
        destinationPath = getUniquePath(canonicalDestPath);
      }
    }

    // 7. Final Move to Library (Cross-device & crash-safe: never unlink old file until new file is safely moved)
    if (path.resolve(currentFilePath) !== path.resolve(destinationPath)) {
      const sameTargetAsOld = Boolean(
        oldPathToDeleteAfterMove &&
        (path.resolve(oldPathToDeleteAfterMove) === path.resolve(destinationPath) ||
          (process.platform === 'win32' &&
            path.resolve(oldPathToDeleteAfterMove).toLowerCase() === path.resolve(destinationPath).toLowerCase()))
      );

      if (sameTargetAsOld && oldPathToDeleteAfterMove && fs.existsSync(oldPathToDeleteAfterMove)) {
        const backupPath = `${oldPathToDeleteAfterMove}.sonargate-upgrade-bak`;
        fs.renameSync(oldPathToDeleteAfterMove, backupPath);
        try {
          await moveFileCrossDeviceSafe(currentFilePath, destinationPath);
          dedupService.removeReplacedDiskFile(backupPath);
        } catch (moveErr) {
          // Restore previous file on move failure
          try {
            if (!fs.existsSync(oldPathToDeleteAfterMove) && fs.existsSync(backupPath)) {
              fs.renameSync(backupPath, oldPathToDeleteAfterMove);
            }
          } catch { /* ignore restore error */ }
          throw moveErr;
        }
      } else {
        await moveFileCrossDeviceSafe(currentFilePath, destinationPath);
        if (oldPathToDeleteAfterMove) {
          dedupService.removeReplacedDiskFile(oldPathToDeleteAfterMove);
        }
      }

      if (isAlreadyInLibrary) {
        pruneEmptyParentDirs(currentFilePath);
      }
    } else if (oldPathToDeleteAfterMove) {
      dedupService.removeReplacedDiskFile(oldPathToDeleteAfterMove);
    }

    const actualDbPath = toLibraryDbPath(destinationPath);

    // 8. Complete Ledger Entry (1 file = 1 entry; non-sticky timestamp bump on upgrade)
    ledgerModel.completeJob(
      jobId,
      'COMPLETED',
      actualDbPath,
      null,
      {
        contentHash,
        audioMd5: parsed.audioMd5,
        isrc: parsed.isrc,
        fileSize: fileStats.size,
        artist,
        album,
        title,
        track: trackNo || '00',
        duration: parsed.duration,
        sampleRate: parsed.sampleRate,
        bitsPerSample: parsed.bitsPerSample
      },
      {
        replaceJobId,
        bumpTimestamp
      }
    );

    // 9. Best-effort update to optional portable manifest
    const updatedJob = ledgerModel.getJobById(jobId);
    if (updatedJob) {
      manifestService.recordEntry({
        id: updatedJob.id,
        source_type: updatedJob.source_type,
        source_reference: updatedJob.source_reference,
        source_channel: updatedJob.source_channel ?? null,
        content_hash: updatedJob.content_hash,
        audio_md5: updatedJob.audio_md5,
        isrc: updatedJob.isrc,
        final_path: updatedJob.final_path,
        file_size: updatedJob.file_size,
        sample_rate: updatedJob.sample_rate,
        bits_per_sample: updatedJob.bits_per_sample,
        created_at: updatedJob.created_at
      });
    }
  } catch (err: any) {
    console.error(`Ingestion Queue Error (Job ${jobId}):`, err);
    const existing = ledgerModel.getJobById(jobId);
    const preservePath = existing?.final_path && fs.existsSync(fromLibraryDbPath(existing.final_path))
      ? existing.final_path
      : null;
    ledgerModel.updateJobStatus(jobId, 'FAILED', preservePath, err.message || 'Unknown error');
  }
};

const ingestionQueue: fastq.queueAsPromised<IngestionTask> = fastq.promise(worker, QUEUE_CONCURRENCY);

export default ingestionQueue;
