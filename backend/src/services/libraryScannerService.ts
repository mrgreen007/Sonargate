import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import ledgerModel from '../models/ledgerModel';
import settingsModel from '../models/settingsModel';
import manifestService, { ManifestIndex } from './manifestService';
import metadataEnrichmentService from './metadataEnrichmentService';
import { compareQuality, isConsistentIsrcMatch, moveFileCrossDeviceSafe } from './dedupService';
import { computeFileSha256, extractFlacMetadata, normalizeValidIsrc, writeFlacTags } from '../utils/flacTagger';
import {
  LIBRARY_DIR,
  buildLibraryRelativePath,
  fromLibraryDbPath,
  pruneEmptyParentDirs,
  toLibraryDbPath
} from '../utils/paths';

export interface ScanProgressStatus {
  isScanning: boolean;
  mode: 'incremental' | 'refresh' | null;
  totalFiles: number;
  processedFiles: number;
  added: number;
  updated: number;
  reconciled: number;
  duplicatesRemoved: number;
  actionNeeded: number;
  lastScanAt: string | null;
  error: string | null;
}

const scanState: ScanProgressStatus = {
  isScanning: false,
  mode: null,
  totalFiles: 0,
  processedFiles: 0,
  added: 0,
  updated: 0,
  reconciled: 0,
  duplicatesRemoved: 0,
  actionNeeded: 0,
  lastScanAt: null,
  error: null
};

const hasDuplicateSuffix = (filePath: string): boolean => /\s\(\d+\)\.flac$/i.test(path.basename(filePath));

const collectFlacFiles = (dir: string, acc: string[] = []): string[] => {
  if (!fs.existsSync(dir)) return acc;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    // Ignore internal .sonargate metadata folder
    if (entry.name === '.sonargate' || entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFlacFiles(fullPath, acc);
    } else if (entry.isFile() && entry.name.endsWith('.sonargate-upgrade-bak')) {
      // Clean up orphaned upgrade backup files if a previous process was killed mid-upgrade
      try {
        const originalTarget = fullPath.slice(0, -'.sonargate-upgrade-bak'.length);
        if (fs.existsSync(originalTarget)) {
          fs.unlinkSync(fullPath);
        } else {
          fs.renameSync(fullPath, originalTarget);
          if (originalTarget.toLowerCase().endsWith('.flac')) acc.push(originalTarget);
        }
      } catch { /* ignore cleanup error */ }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.flac')) {
      acc.push(fullPath);
    }
  }
  return acc;
};

const findDuplicateWinner = (
  currentDbPath: string,
  meta: {
    contentHash: string;
    audioMd5: string | null;
    isrc: string | null;
    artist: string | null;
    album: string | null;
    title: string | null;
    duration: number | null;
  }
): any | null => {
  // Check exact hash or audioMd5
  const byHash = ledgerModel.checkExistsByHash(meta.contentHash);
  if (byHash && byHash.final_path && byHash.final_path !== currentDbPath && (byHash.status === 'COMPLETED' || byHash.status === 'ACTION_NEEDED')) {
    if (fs.existsSync(fromLibraryDbPath(byHash.final_path))) return byHash;
  }

  if (meta.audioMd5) {
    const byAudio = ledgerModel.checkExistsByAudioMd5(meta.audioMd5);
    if (byAudio && byAudio.final_path && byAudio.final_path !== currentDbPath && (byAudio.status === 'COMPLETED' || byAudio.status === 'ACTION_NEEDED')) {
      if (fs.existsSync(fromLibraryDbPath(byAudio.final_path))) return byAudio;
    }
  }

  const validIsrc = normalizeValidIsrc(meta.isrc);
  if (validIsrc) {
    const byIsrc = ledgerModel.checkExistsByIsrc(validIsrc);
    if (
      byIsrc &&
      byIsrc.final_path &&
      byIsrc.final_path !== currentDbPath &&
      (byIsrc.status === 'COMPLETED' || byIsrc.status === 'ACTION_NEEDED') &&
      isConsistentIsrcMatch(meta, byIsrc)
    ) {
      if (fs.existsSync(fromLibraryDbPath(byIsrc.final_path))) return byIsrc;
    }
  }

  if (meta.artist && meta.title) {
    const sigMatches = ledgerModel.findByTrackSignature(meta.artist, meta.album, meta.title, meta.duration);
    for (const row of sigMatches) {
      if (row.final_path && row.final_path !== currentDbPath && fs.existsSync(fromLibraryDbPath(row.final_path))) {
        return row;
      }
    }
  }

  return null;
};

const findMatchingMissingJob = (contentHash: string, audioMd5: string | null): any | null => {
  const missingRows = ledgerModel.getLibraryEntries().filter((r) => r.status === 'MISSING');
  for (const row of missingRows) {
    if (row.content_hash && row.content_hash === contentHash) return row;
    if (audioMd5 && row.audio_md5 && row.audio_md5 === audioMd5) return row;
  }
  return null;
};

const resolveSourceFromManifest = (
  manifestIndex: ManifestIndex,
  dbPath: string,
  contentHash: string
): { sourceType: string; sourceReference: string; sourceChannel: string | null; createdAt: string | null } => {
  const entry = manifestIndex.byFinalPath.get(dbPath) || manifestIndex.byHash.get(contentHash);
  if (entry && entry.source_type && entry.source_reference) {
    const refOwner = ledgerModel.checkExistsByReference(entry.source_reference);
    if (!refOwner || refOwner.final_path === dbPath) {
      return {
        sourceType: entry.source_type,
        sourceReference: entry.source_reference,
        sourceChannel: entry.source_channel ?? null,
        createdAt: entry.created_at ?? null
      };
    }
  }

  return {
    sourceType: 'LIBRARY',
    sourceReference: `lib_${contentHash}`,
    sourceChannel: null,
    createdAt: null
  };
};

let activeScanPromise: Promise<ScanProgressStatus> | null = null;

const libraryScannerService = {
  getScanStatus: (): ScanProgressStatus => ({ ...scanState }),

  waitUntilIdle: async (): Promise<void> => {
    if (activeScanPromise) {
      await activeScanPromise.catch(() => undefined);
    }
  },

  scanLibrary: async (options: { refresh?: boolean } = {}): Promise<ScanProgressStatus> => {
    if (scanState.isScanning && activeScanPromise) {
      return activeScanPromise;
    }

    const run = async (): Promise<ScanProgressStatus> => {
      const refresh = Boolean(options.refresh);
      scanState.isScanning = true;
      scanState.mode = refresh ? 'refresh' : 'incremental';
      scanState.totalFiles = 0;
      scanState.processedFiles = 0;
      scanState.added = 0;
      scanState.updated = 0;
      scanState.reconciled = 0;
      scanState.duplicatesRemoved = 0;
      scanState.actionNeeded = 0;
      scanState.error = null;

      try {
        // 1. Clean up ghosts for files deleted externally
        ledgerModel.cleanupGhostRecords();

        // 2. Load optional advisory manifest
        const manifestIndex = manifestService.loadIndex();

        // 3. Collect all .flac files, sorting clean/canonical filenames before "(1)" clones
        const files = collectFlacFiles(LIBRARY_DIR).sort((a, b) => {
          const aDup = hasDuplicateSuffix(a) ? 1 : 0;
          const bDup = hasDuplicateSuffix(b) ? 1 : 0;
          if (aDup !== bDup) return aDup - bDup;
          return a.localeCompare(b);
        });

        scanState.totalFiles = files.length;

        for (const filePath of files) {
          try {
            if (!fs.existsSync(filePath)) {
              scanState.processedFiles++;
              continue;
            }

            let currentAbsPath = filePath;
            let currentDbPath = toLibraryDbPath(currentAbsPath);
            let stats = fs.statSync(currentAbsPath);

            const existingAtInitialPath = ledgerModel.checkExistsByFinalPath(currentDbPath);

            // Never race with an active ingestionQueue job for this path
            if (
              existingAtInitialPath &&
              (existingAtInitialPath.status === 'PENDING' || existingAtInitialPath.status === 'DOWNLOADING')
            ) {
              scanState.processedFiles++;
              continue;
            }

            // Fast path in incremental mode when file is already indexed with full metadata
            if (
              !refresh &&
              existingAtInitialPath &&
              existingAtInitialPath.file_size === stats.size &&
              existingAtInitialPath.content_hash &&
              existingAtInitialPath.sample_rate &&
              (existingAtInitialPath.status === 'ACTION_NEEDED' ||
                (existingAtInitialPath.status === 'COMPLETED' && existingAtInitialPath.artist && existingAtInitialPath.title))
            ) {
              scanState.processedFiles++;
              continue;
            }

            let parsed = await extractFlacMetadata(currentAbsPath);
            let contentHash = await computeFileSha256(currentAbsPath);

            // Standardize & enrich missing tags / cover art when back-feeding new files or refreshing library
            const needsTagOrCoverEnrichment =
              !parsed.artist || !parsed.album || !parsed.title || (refresh && !parsed.hasPicture);

            if (needsTagOrCoverEnrichment) {
              const enriched = await metadataEnrichmentService.resolveMetadata(
                currentAbsPath,
                parsed,
                path.basename(currentAbsPath)
              );

              if (enriched.tagsChanged && (enriched.complete || enriched.coverBuffer)) {
                await writeFlacTags(
                  currentAbsPath,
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
                parsed = await extractFlacMetadata(currentAbsPath);
                contentHash = await computeFileSha256(currentAbsPath);
                stats = fs.statSync(currentAbsPath);
              }
            }

            const hasRequiredTags = Boolean(parsed.artist && parsed.album && parsed.title);
            const expectedRel = hasRequiredTags
              ? buildLibraryRelativePath(parsed.artist, parsed.album, parsed.track, parsed.title)
              : null;
            const expectedAbsPath = expectedRel ? path.join(LIBRARY_DIR, expectedRel) : null;
            const expectedDbPath = expectedAbsPath ? toLibraryDbPath(expectedAbsPath) : null;

            // 1) Deduplicate against already-indexed library entries first (keep highest quality)
            const dupWinner = findDuplicateWinner(currentDbPath, {
              contentHash,
              audioMd5: parsed.audioMd5,
              isrc: parsed.isrc,
              artist: parsed.artist,
              album: parsed.album,
              title: parsed.title,
              duration: parsed.duration
            });

            let supersededOldWinner: { id: string; sourceType: string; sourceReference: string } | null = null;

            if (dupWinner) {
              const qualityCmp = compareQuality(
                { bitsPerSample: parsed.bitsPerSample, sampleRate: parsed.sampleRate },
                { bitsPerSample: dupWinner.bits_per_sample, sampleRate: dupWinner.sample_rate }
              );

              const currentIsAtCanonical = Boolean(
                expectedDbPath && currentDbPath === expectedDbPath && dupWinner.final_path !== expectedDbPath
              );
              const currentBeatsActionNeeded = dupWinner.status === 'ACTION_NEEDED' && hasRequiredTags;
              const currentIsCleaner =
                currentBeatsActionNeeded ||
                currentIsAtCanonical ||
                (hasDuplicateSuffix(dupWinner.final_path || '') && !hasDuplicateSuffix(currentDbPath));

              if (qualityCmp > 0 || (qualityCmp === 0 && currentIsCleaner)) {
                // Current file wins -> remove old winner from disk and DB
                supersededOldWinner = {
                  id: dupWinner.id,
                  sourceType: dupWinner.source_type,
                  sourceReference: dupWinner.source_reference
                };
                const oldWinnerAbs = fromLibraryDbPath(dupWinner.final_path);
                if (fs.existsSync(oldWinnerAbs)) {
                  fs.unlinkSync(oldWinnerAbs);
                  pruneEmptyParentDirs(oldWinnerAbs);
                }
                ledgerModel.deleteJob(dupWinner.id);
                scanState.duplicatesRemoved++;
              } else {
                // Existing winner stays -> delete redundant current file from disk (and any stale ledger row for it)
                if (fs.existsSync(currentAbsPath)) {
                  fs.unlinkSync(currentAbsPath);
                  pruneEmptyParentDirs(currentAbsPath);
                }
                if (existingAtInitialPath && existingAtInitialPath.id !== dupWinner.id) {
                  if (existingAtInitialPath.source_type === 'TELEGRAM') {
                    ledgerModel.recordSupersededTelegramRef(
                      existingAtInitialPath.source_reference,
                      dupWinner.id,
                      'Removed redundant duplicate during library scan'
                    );
                  }
                  ledgerModel.repointSupersededWinner(existingAtInitialPath.id, dupWinner.id);
                  ledgerModel.deleteJob(existingAtInitialPath.id);
                } else if (!existingAtInitialPath) {
                  const manifestDup = manifestIndex.byFinalPath.get(currentDbPath) || manifestIndex.byHash.get(contentHash);
                  if (
                    manifestDup?.source_type === 'TELEGRAM' &&
                    manifestDup.source_reference &&
                    manifestDup.source_reference !== dupWinner.source_reference
                  ) {
                    ledgerModel.recordSupersededTelegramRef(
                      manifestDup.source_reference,
                      dupWinner.id,
                      'Removed redundant duplicate during library scan'
                    );
                  }
                }

                // If the winner was blocked earlier from moving to its canonical path because this losing file occupied it,
                // promote the winner into the now-freed canonical path.
                const winnerHasTags = Boolean(dupWinner.artist && dupWinner.album && dupWinner.title);
                if (winnerHasTags && dupWinner.final_path) {
                  const winnerExpectedRel = buildLibraryRelativePath(
                    dupWinner.artist,
                    dupWinner.album,
                    dupWinner.track,
                    dupWinner.title
                  );
                  const winnerExpectedAbs = path.join(LIBRARY_DIR, winnerExpectedRel);
                  const winnerExpectedDb = toLibraryDbPath(winnerExpectedAbs);
                  const winnerCurrentAbs = fromLibraryDbPath(dupWinner.final_path);

                  if (
                    dupWinner.final_path !== winnerExpectedDb &&
                    fs.existsSync(winnerCurrentAbs) &&
                    !fs.existsSync(winnerExpectedAbs)
                  ) {
                    await moveFileCrossDeviceSafe(winnerCurrentAbs, winnerExpectedAbs);
                    pruneEmptyParentDirs(winnerCurrentAbs);
                    ledgerModel.updateJobStatus(dupWinner.id, dupWinner.status, winnerExpectedDb, dupWinner.error_reason ?? null);
                  }
                }

                scanState.duplicatesRemoved++;
                scanState.processedFiles++;
                continue;
              }
            }

            // 2) Canonical path standardization AFTER lower-quality blockers have been cleared
            if (expectedAbsPath && expectedDbPath) {
              if (path.resolve(currentAbsPath) !== path.resolve(expectedAbsPath)) {
                const isCaseOnlyRename =
                  process.platform === 'win32' &&
                  path.resolve(currentAbsPath).toLowerCase() === path.resolve(expectedAbsPath).toLowerCase();

                if (isCaseOnlyRename || !fs.existsSync(expectedAbsPath)) {
                  await moveFileCrossDeviceSafe(currentAbsPath, expectedAbsPath);
                  pruneEmptyParentDirs(currentAbsPath);
                  currentAbsPath = expectedAbsPath;
                  currentDbPath = expectedDbPath;
                }
              }
            }

            // 3) Reconcile moved/renamed row (either existing row from initial path before move, or MISSING row)
            const existingFinalEntry = ledgerModel.checkExistsByFinalPath(currentDbPath);
            const movedFromExisting =
              existingAtInitialPath && existingAtInitialPath.id !== existingFinalEntry?.id ? existingAtInitialPath : null;
            const missingMatch = !existingFinalEntry && !movedFromExisting ? findMatchingMissingJob(contentHash, parsed.audioMd5) : null;
            const reconcileRow = movedFromExisting || missingMatch;

            const missingTagAction = settingsModel.getSetting('missing_tag_action') || 'manual';
            const shouldFlagActionNeeded = !hasRequiredTags && missingTagAction === 'manual';

            const status = shouldFlagActionNeeded ? 'ACTION_NEEDED' : 'COMPLETED';
            const errorReason = shouldFlagActionNeeded
              ? 'Missing audio metadata (Artist, Album, or Title). Manual action required.'
              : null;

            if (status === 'ACTION_NEEDED') {
              scanState.actionNeeded++;
            }

            const existingSourceOwner = movedFromExisting || existingFinalEntry;
            const manifestSource = resolveSourceFromManifest(manifestIndex, currentDbPath, contentHash);
            const targetId = reconcileRow?.id || existingFinalEntry?.id || crypto.randomUUID();

            let safeSourceRef = manifestSource.sourceReference;
            const existingRefOwner = ledgerModel.checkExistsByReference(safeSourceRef);
            if (existingRefOwner && existingRefOwner.id !== targetId) {
              safeSourceRef = `lib_${targetId}`;
            }

            const savedId = ledgerModel.upsertLibraryEntry({
              id: targetId,
              sourceType: existingSourceOwner?.source_type || manifestSource.sourceType,
              sourceReference: existingSourceOwner?.source_reference || safeSourceRef,
              sourceChannel: existingSourceOwner?.source_channel ?? manifestSource.sourceChannel,
              originalFilename: existingSourceOwner?.original_filename || path.basename(currentAbsPath),
              finalPath: currentDbPath,
              status,
              errorReason,
              reconcileMissingId: reconcileRow?.id || null,
              createdAt: manifestSource.createdAt,
              meta: {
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
              }
            });

            if (supersededOldWinner) {
              if (supersededOldWinner.sourceType === 'TELEGRAM') {
                ledgerModel.recordSupersededTelegramRef(
                  supersededOldWinner.sourceReference,
                  savedId,
                  'Superseded by higher-quality or canonical file during library scan'
                );
              }
              ledgerModel.repointSupersededWinner(supersededOldWinner.id, savedId);
            }

            if (missingMatch) {
              scanState.reconciled++;
            } else if (existingFinalEntry || movedFromExisting) {
              scanState.updated++;
            } else {
              scanState.added++;
            }
          } catch (fileErr: any) {
            console.error(`[LibraryScanner] Error processing ${filePath}: ${fileErr.message}`);
          }

          scanState.processedFiles++;
        }

        // Compact optional manifest from final COMPLETED ledger rows
        manifestService.compactFromLedgerRows(ledgerModel.getCompletedEntries());
        scanState.lastScanAt = new Date().toISOString();
      } catch (err: any) {
        console.error('[LibraryScanner] Scan crashed:', err);
        scanState.error = err.message || 'Library scan failed';
      } finally {
        scanState.isScanning = false;
        scanState.mode = null;
        activeScanPromise = null;
      }

      return { ...scanState };
    };

    activeScanPromise = run();
    return activeScanPromise;
  }
};

export default libraryScannerService;
