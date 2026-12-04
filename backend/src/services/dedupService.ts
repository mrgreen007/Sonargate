import fs from 'fs';
import path from 'path';
import ledgerModel from '../models/ledgerModel';
import { extractFlacMetadata, normalizeValidIsrc } from '../utils/flacTagger';
import { fromLibraryDbPath, pruneEmptyParentDirs } from '../utils/paths';

const normalizeTitleForCheck = (t?: string | null): string =>
  (t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Guards ISRC matches against copy-pasted album ISRCs: if both tracks have titles & durations
 * and clearly represent completely different songs, do not treat them as duplicates.
 */
export const isConsistentIsrcMatch = (
  incoming: { title?: string | null; duration?: number | null },
  existing: { title?: string | null; duration?: number | null }
): boolean => {
  const incTitle = normalizeTitleForCheck(incoming.title);
  const extTitle = normalizeTitleForCheck(existing.title);
  if (incTitle && extTitle) {
    const titleMatches = incTitle === extTitle || incTitle.includes(extTitle) || extTitle.includes(incTitle);
    if (!titleMatches && incoming.duration && existing.duration) {
      if (Math.abs(Number(incoming.duration) - Number(existing.duration)) > 10) {
        return false;
      }
    }
  }
  return true;
};

export interface AudioQuality {
  bitsPerSample?: number | null;
  sampleRate?: number | null;
}

/**
 * Returns > 0 if incoming is strictly higher quality than existing,
 * < 0 if strictly lower, 0 if equal.
 */
export const compareQuality = (incoming: AudioQuality, existing: AudioQuality): number => {
  const incBps = incoming.bitsPerSample && incoming.bitsPerSample > 0 ? incoming.bitsPerSample : 16;
  const extBps = existing.bitsPerSample && existing.bitsPerSample > 0 ? existing.bitsPerSample : 16;
  if (incBps !== extBps) {
    return incBps > extBps ? 1 : -1;
  }

  const incSr = incoming.sampleRate && incoming.sampleRate > 0 ? incoming.sampleRate : 44100;
  const extSr = existing.sampleRate && existing.sampleRate > 0 ? existing.sampleRate : 44100;
  if (incSr !== extSr) {
    return incSr > extSr ? 1 : -1;
  }

  return 0;
};

export const moveFileCrossDeviceSafe = async (srcPath: string, destPath: string): Promise<void> => {
  const destDir = path.dirname(destPath);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  try {
    await fs.promises.rename(srcPath, destPath);
  } catch (err: any) {
    if (err.code === 'EXDEV') {
      await fs.promises.copyFile(srcPath, destPath);
      await fs.promises.unlink(srcPath);
    } else {
      throw err;
    }
  }
};

export const isGhostRecord = (row: any): boolean => {
  if (!row) return false;
  if ((row.status === 'COMPLETED' || row.status === 'ACTION_NEEDED') && row.final_path) {
    const absPath = fromLibraryDbPath(row.final_path);
    if (!fs.existsSync(absPath)) {
      console.log(`[Dedup] Ghost record detected for ${row.final_path}. Cleaning up stale ledger entry.`);
      ledgerModel.deleteJob(row.id);
      return true;
    }
  }
  return false;
};

export interface CandidateCheckInput {
  jobId?: string;
  currentFilePath?: string | null;
  contentHash?: string | null;
  audioMd5?: string | null;
  isrc?: string | null;
  artist?: string | null;
  album?: string | null;
  title?: string | null;
  duration?: number | null;
  sampleRate?: number | null;
  bitsPerSample?: number | null;
  targetDbPath?: string | null;
}

export type CandidateDecision =
  | { action: 'PROCEED' }
  | { action: 'SKIP_DUPLICATE'; reason: string; existingRow?: any }
  | { action: 'UPGRADE_REPLACE'; existingRow?: any; existingDiskPath?: string };

const dedupService = {
  /**
   * Quick Tier 2 check before queuing (exact content_hash or audio_md5).
   */
  checkExactBinaryDuplicate: (contentHash?: string | null, audioMd5?: string | null, excludeJobId?: string): any | null => {
    if (contentHash) {
      const byHash = ledgerModel.checkExistsByHash(contentHash);
      if (byHash && byHash.id !== excludeJobId && byHash.status !== 'FAILED' && byHash.status !== 'MISSING') {
        if (!isGhostRecord(byHash)) {
          return byHash;
        }
      }
    }

    if (audioMd5) {
      const byAudio = ledgerModel.checkExistsByAudioMd5(audioMd5);
      if (byAudio && byAudio.id !== excludeJobId && byAudio.status !== 'FAILED' && byAudio.status !== 'MISSING') {
        if (!isGhostRecord(byAudio)) {
          return byAudio;
        }
      }
    }

    return null;
  },

  /**
   * Full Tier 2 + Tier 3 + Quality Upgrade evaluation before committing a file to /library.
   */
  evaluateCandidateForLibrary: async (input: CandidateCheckInput): Promise<CandidateDecision> => {
    // 1. Exact SHA-256 or identical decoded PCM audio_md5 -> always duplicate (cannot upgrade identical PCM)
    const exactMatch = dedupService.checkExactBinaryDuplicate(input.contentHash, input.audioMd5, input.jobId);
    if (exactMatch) {
      return {
        action: 'SKIP_DUPLICATE',
        reason: exactMatch.content_hash === input.contentHash
          ? 'Duplicate file: identical SHA-256 content already exists.'
          : 'Duplicate track: identical lossless audio stream (audioMD5) already exists.',
        existingRow: exactMatch
      };
    }

    // 2. Track-level candidates: ISRC, normalized (Artist, Album, Title, Duration), and target path
    const candidates: any[] = [];
    const seenIds = new Set<string>();

    const addCandidate = (row: any) => {
      if (!row || row.id === input.jobId || seenIds.has(row.id)) return;
      if (row.status === 'FAILED' || row.status === 'MISSING') return;
      if (isGhostRecord(row)) return;
      seenIds.add(row.id);
      candidates.push(row);
    };

    const validIsrc = normalizeValidIsrc(input.isrc);
    if (validIsrc) {
      const isrcCandidate = ledgerModel.checkExistsByIsrc(validIsrc);
      if (isrcCandidate && isConsistentIsrcMatch(input, isrcCandidate)) {
        addCandidate(isrcCandidate);
      }
    }

    if (input.artist && input.title) {
      const sigMatches = ledgerModel.findByTrackSignature(input.artist, input.album, input.title, input.duration);
      for (const m of sigMatches) addCandidate(m);
    }

    if (input.targetDbPath) {
      addCandidate(ledgerModel.checkExistsByFinalPath(input.targetDbPath));
    }

    // Pick the highest-quality existing candidate
    if (candidates.length > 0) {
      let bestExisting = candidates[0];
      for (let i = 1; i < candidates.length; i++) {
        const cmp = compareQuality(
          { bitsPerSample: candidates[i].bits_per_sample, sampleRate: candidates[i].sample_rate },
          { bitsPerSample: bestExisting.bits_per_sample, sampleRate: bestExisting.sample_rate }
        );
        if (cmp > 0) bestExisting = candidates[i];
      }

      // If existing is still PENDING/DOWNLOADING without quality metadata yet, skip duplicate
      if (bestExisting.status === 'PENDING' || bestExisting.status === 'DOWNLOADING') {
        return {
          action: 'SKIP_DUPLICATE',
          reason: 'Duplicate track is already queued or downloading.',
          existingRow: bestExisting
        };
      }

      const qualityDiff = compareQuality(
        { bitsPerSample: input.bitsPerSample, sampleRate: input.sampleRate },
        { bitsPerSample: bestExisting.bits_per_sample, sampleRate: bestExisting.sample_rate }
      );

      const incomingHasCompleteTags = Boolean(input.artist && input.album && input.title);
      if (qualityDiff > 0 || (qualityDiff === 0 && bestExisting.status === 'ACTION_NEEDED' && incomingHasCompleteTags)) {
        return {
          action: 'UPGRADE_REPLACE',
          existingRow: bestExisting,
          existingDiskPath: bestExisting.final_path ? fromLibraryDbPath(bestExisting.final_path) : undefined
        };
      }

      return {
        action: 'SKIP_DUPLICATE',
        reason: `Duplicate track already in library at equal or higher quality (${bestExisting.bits_per_sample || 16}-bit/${bestExisting.sample_rate || 44100}Hz).`,
        existingRow: bestExisting
      };
    }

    // 3. Unindexed file sitting at the exact destination path on disk (safety guard)
    if (input.targetDbPath) {
      const absDest = fromLibraryDbPath(input.targetDbPath);
      const isSamePhysicalFile = Boolean(
        input.currentFilePath &&
        (path.resolve(absDest) === path.resolve(input.currentFilePath) ||
          (process.platform === 'win32' && path.resolve(absDest).toLowerCase() === path.resolve(input.currentFilePath).toLowerCase()))
      );
      if (!isSamePhysicalFile && fs.existsSync(absDest)) {
        try {
          const existingDiskMeta = await extractFlacMetadata(absDest);
          if (input.audioMd5 && existingDiskMeta.audioMd5 && input.audioMd5 === existingDiskMeta.audioMd5) {
            return {
              action: 'SKIP_DUPLICATE',
              reason: 'Duplicate audio file already present at target library path.'
            };
          }
          const qualityDiff = compareQuality(
            { bitsPerSample: input.bitsPerSample, sampleRate: input.sampleRate },
            { bitsPerSample: existingDiskMeta.bitsPerSample, sampleRate: existingDiskMeta.sampleRate }
          );
          if (qualityDiff > 0) {
            return {
              action: 'UPGRADE_REPLACE',
              existingDiskPath: absDest
            };
          }
          return {
            action: 'SKIP_DUPLICATE',
            reason: 'Track already exists at target library path at equal or higher quality.'
          };
        } catch {
          // If unreadable/corrupt on disk, allow replacement
          return {
            action: 'UPGRADE_REPLACE',
            existingDiskPath: absDest
          };
        }
      }
    }

    return { action: 'PROCEED' };
  },

  removeReplacedDiskFile: (diskPath?: string | null) => {
    if (!diskPath) return;
    try {
      if (fs.existsSync(diskPath)) {
        fs.unlinkSync(diskPath);
        pruneEmptyParentDirs(diskPath);
      }
    } catch (err: any) {
      console.warn(`[Dedup] Failed to delete replaced file ${diskPath}: ${err.message}`);
    }
  }
};

export default dedupService;
