import path from 'path';
import fs from 'fs';
import ledgerModel from '../models/ledgerModel';
import settingsModel from '../models/settingsModel';
import ingestionQueue from '../queue/ingestionQueue';
import dedupService from './dedupService';
import { computeFileSha256, extractFlacMetadata } from '../utils/flacTagger';
import { STAGING_DIR, ensureAppDirectories } from '../utils/paths';

ensureAppDirectories();

export const FLACAPI_DOWNLOAD_PROVIDERS = [
  'tidal-web',
  'qobuz-web',
  'deezer',
  'amazon',
  'beatport',
  'ytmusic-spotiflac',
  'soundcloud',
  'jiosaavn',
  'jellyfin'
] as const;

export const FLACAPI_DOWNLOAD_PROVIDER_SET = new Set<string>(FLACAPI_DOWNLOAD_PROVIDERS);
export const FLACAPI_ITEM_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const getFlacapiBaseUrl = (): string | null => {
  const endpoint = settingsModel.getSetting('flacapi_endpoint');
  if (!endpoint || !endpoint.trim()) return null;
  return endpoint.trim().replace(/\/+$/, '');
};

export const extractFlacapiErrorMessage = async (res: globalThis.Response, fallback: string): Promise<string> => {
  try {
    const data = (await res.json()) as any;
    return data?.message || data?.error || fallback;
  } catch {
    return fallback;
  }
};

const parseContentDispositionFilename = (disposition: string | null): string | null => {
  if (!disposition) return null;

  // Prefer RFC 5987 filename*=UTF-8''... when present
  const extMatch = disposition.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (extMatch && extMatch[1]) {
    try {
      const decoded = decodeURIComponent(extMatch[1].trim().replace(/^"|"$/g, ''));
      const base = path.basename(decoded);
      if (base) return base;
    } catch {
      // Fall back to standard filename="..."
    }
  }

  const stdMatch = disposition.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
  if (stdMatch && stdMatch[1]) {
    const base = path.basename(stdMatch[1].trim());
    if (base) return base;
  }

  return null;
};

interface ProgressInfo {
  progress: number;
  bytes_received: number;
  bytes_total: number;
  speed_mbps: number;
  stage: string;
  is_downloading: boolean;
  trackId: string;
  status: string;
  pending_auth?: any[];
  error?: string;
}

interface PendingAuthChallenge {
  jobId: string;
  trackId: string;
  original_filename: string;
  created_at: string;
  pending_auth: any[];
  error?: string;
  updatedAt: number;
}

const PENDING_AUTH_TTL_MS = 10 * 60 * 1000;
const activeProgress = new Map<string, ProgressInfo>();
const pendingAuthChallenges = new Map<string, PendingAuthChallenge>();
const processingJobs = new Set<string>();
let pollingIntervalId: NodeJS.Timeout | null = null;
let isPolling = false;

const flacapiService = {
  startPolling: () => {
    if (pollingIntervalId) return;
    
    console.log('[Flacapi Service] Starting background progress poller...');
    pollingIntervalId = setInterval(async () => {
      await flacapiService.pollTick();
    }, 5000); // Check progress every 5 seconds
  },

  stopPolling: () => {
    if (pollingIntervalId) {
      clearInterval(pollingIntervalId);
      pollingIntervalId = null;
      console.log('[Flacapi Service] Stopped background progress poller.');
    }
  },

  pollTick: async () => {
    if (isPolling) return;
    isPolling = true;

    try {
      const endpoint = getFlacapiBaseUrl();
      if (!endpoint) {
        isPolling = false;
        return;
      }

      // Prune stale CAPTCHA challenges
      const now = Date.now();
      for (const [id, challenge] of pendingAuthChallenges.entries()) {
        if (now - challenge.updatedAt > PENDING_AUTH_TTL_MS) {
          pendingAuthChallenges.delete(id);
        }
      }

      // Query jobs with status = 'DOWNLOADING' and source_type = 'FLACAPI'
      const downloadingJobs = ledgerModel.getDownloadingFlacapiJobs();
      if (!downloadingJobs || downloadingJobs.length === 0) {
        isPolling = false;
        return;
      }

      for (const job of downloadingJobs) {
        if (processingJobs.has(job.id)) {
          continue;
        }

        // Mark job as currently processing so consecutive ticks don't touch it
        processingJobs.add(job.id);
        
        // Execute progress check for this job asynchronously so they don't block each other
        flacapiService.checkJobProgress(job, endpoint).finally(() => {
          processingJobs.delete(job.id);
        });
      }
    } catch (err) {
      console.error('[Flacapi Service] Error in pollTick:', err);
    } finally {
      isPolling = false;
    }
  },

  checkJobProgress: async (job: any, endpoint: string) => {
    try {
      const url = `${endpoint}/api/v1/download/progress?itemId=${encodeURIComponent(job.source_reference)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      
      if (!res.ok) {
        if (res.status === 404 || res.status === 410) {
          console.warn(`[Flacapi Service] Job ${job.id} (Ref: ${job.source_reference}) not found or expired on Flacapi server. Marking as FAILED.`);
          ledgerModel.updateJobStatus(job.id, 'FAILED', null, 'Download session expired or not found on Flacapi server.');
          activeProgress.delete(job.id);
        } else {
          console.error(`[Flacapi Service] Failed to fetch progress for job ${job.id}: HTTP ${res.status} ${res.statusText}`);
        }
        return;
      }

      const data = (await res.json()) as any;
      const status = data.status || 'preparing';
      const progress = typeof data.progress === 'number' ? data.progress : 0.0;
      const bytesReceived = typeof data.bytes_received === 'number' ? data.bytes_received : 0;
      const bytesTotal = typeof data.bytes_total === 'number' ? data.bytes_total : 0;
      const speedMbps = typeof data.speed_mbps === 'number' ? data.speed_mbps : 0.0;
      const stage = typeof data.stage === 'string' ? data.stage : '';
      const isDownloadingFlag = typeof data.is_downloading === 'boolean' ? data.is_downloading : false;
      const errorMsg = data.error || 'Flacapi download failed';

      const hasAuth = Array.isArray(data.pending_auth) && data.pending_auth.length > 0;

      // Update progress state
      activeProgress.set(job.id, {
        progress,
        bytes_received: bytesReceived,
        bytes_total: bytesTotal,
        speed_mbps: speedMbps,
        stage,
        is_downloading: isDownloadingFlag,
        trackId: job.source_channel || '', // track_id was stored in source_channel
        status,
        pending_auth: hasAuth ? data.pending_auth : undefined,
        error: data.error
      });

      if (status === 'completed') {
        pendingAuthChallenges.delete(job.id);
        console.log(`[Flacapi Service] Job ${job.id} download completed on Flacapi server. Fetching file...`);
        await flacapiService.retrieveFinalizedFile(job, endpoint);
      } else if (status === 'failed') {
        if (hasAuth) {
          pendingAuthChallenges.set(job.id, {
            jobId: job.id,
            trackId: job.source_channel || job.id,
            original_filename: job.original_filename,
            created_at: job.created_at,
            pending_auth: data.pending_auth,
            error: errorMsg,
            updatedAt: Date.now()
          });
        }
        console.error(`[Flacapi Service] Job ${job.id} failed on Flacapi server: ${errorMsg}`);
        ledgerModel.updateJobStatus(job.id, 'FAILED', null, errorMsg);
        activeProgress.delete(job.id);
      }
    } catch (err: any) {
      console.error(`[Flacapi Service] Error polling job ${job.id} progress:`, err.message || err);
    }
  },

  retrieveFinalizedFile: async (job: any, endpoint: string) => {
    const tempPath = path.join(STAGING_DIR, `temp_${job.id}.tmp`);
    try {
      const fileUrl = `${endpoint}/api/v1/download/file?itemId=${encodeURIComponent(job.source_reference)}`;
      const fileRes = await fetch(fileUrl);

      if (!fileRes.ok) {
        if (fileRes.status === 409) {
          // Download/finalization still active on Flacapi server; retry on next poll tick
          console.log(`[Flacapi Service] File for job ${job.id} still finalizing (409). Retrying on next poll.`);
          return;
        }
        const errDetail = await extractFlacapiErrorMessage(fileRes, `HTTP ${fileRes.status} ${fileRes.statusText}`);
        throw new Error(`Failed to download binary file (${fileRes.status}): ${errDetail}`);
      }

      // Read Content-Disposition for filename safely (including RFC 5987 filename*=UTF-8'')
      const disposition = fileRes.headers.get('content-disposition');
      const originalFilename = parseContentDispositionFilename(disposition) || job.original_filename || 'downloaded_track.flac';

      // Stream to temp staging file
      const buffer = await fileRes.arrayBuffer();
      fs.writeFileSync(tempPath, Buffer.from(buffer));

      // Calculate SHA-256 hash & audio_md5 for deduplication
      const fileHash = await computeFileSha256(tempPath);
      const ext = path.extname(originalFilename) || '.flac';
      let audioMd5: string | null = null;
      if (ext.toLowerCase() === '.flac') {
        try {
          const parsed = await extractFlacMetadata(tempPath);
          audioMd5 = parsed.audioMd5;
        } catch {
          // Ingestion worker will validate
        }
      }

      // Exact binary / PCM deduplication (Tier 2/3)
      const exactMatch = dedupService.checkExactBinaryDuplicate(fileHash, audioMd5, job.id);
      if (exactMatch) {
        console.warn(`[Flacapi Service] Duplicate detected for job ${job.id} (Hash: ${fileHash}). Discarding file.`);
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        ledgerModel.updateJobStatus(job.id, 'FAILED', null, 'Duplicate file: already exists in library or staging.');
        activeProgress.delete(job.id);
        return;
      }

      // Rename temp file to UUID + correct extension in STAGING_DIR
      const finalStagingPath = path.join(STAGING_DIR, `${job.id}${ext}`);
      
      fs.renameSync(tempPath, finalStagingPath);
      const stats = fs.statSync(finalStagingPath);

      // Preserve ISRC from job column or placeholder filename
      let isrc: string | null = job.isrc || null;
      if (!isrc && job.original_filename && job.original_filename.startsWith('ISRC: ')) {
        isrc = job.original_filename.substring('ISRC: '.length);
      }

      // Update Ledger entry and queue for ingestion worker
      ledgerModel.updateJobAfterDownload(job.id, fileHash, stats.size, originalFilename, 'PENDING', isrc);
      
      ingestionQueue.push({ jobId: job.id, filePath: finalStagingPath, source: 'FLACAPI' }).catch(err => {
        console.error(`Queue Push Error for Job ${job.id}:`, err);
      });

      console.log(`[Flacapi Service] Job ${job.id} successfully queued for Ingestion Queue.`);
      activeProgress.delete(job.id);
    } catch (err: any) {
      console.error(`[Flacapi Service] File retrieval failed for job ${job.id}:`, err.message || err);
      
      if (fs.existsSync(tempPath)) {
        try { fs.unlinkSync(tempPath); } catch (_) {
          // ignore cleanup error
        }
      }
      
      ledgerModel.updateJobStatus(job.id, 'FAILED', null, `Failed to retrieve completed download file: ${err.message || err}`);
      activeProgress.delete(job.id);
    }
  },

  checkHealth: async (): Promise<{ status: string; detail?: string }> => {
    try {
      const endpoint = getFlacapiBaseUrl();
      if (!endpoint) {
        return { status: 'offline', detail: 'Flacapi endpoint is not configured in settings.' };
      }

      const res = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) {
        return { status: 'offline', detail: `Server returned status ${res.status}` };
      }

      const data = (await res.json()) as any;
      const status = data.status || 'ok';
      const upstreamStatus = data.upstream?.status || 'ok';

      // Status mapping rules:
      // Green = 'ok'
      // Yellow = 'degraded'
      // Red = 'maintenance' or 'offline'
      if (upstreamStatus === 'maintenance') {
        return { status: 'maintenance', detail: data.upstream?.message || 'Upstream service is currently in maintenance mode.' };
      } else if (upstreamStatus === 'offline') {
        return { status: 'offline', detail: data.upstream?.error || 'Upstream service is unreachable.' };
      } else if (upstreamStatus === 'degraded') {
        return { status: 'degraded', detail: 'Service is operating at degraded capacity.' };
      }

      if (status !== 'ok') {
        return { status: 'offline', detail: 'Service health check reports non-ok status.' };
      }

      return { status: 'ok' };
    } catch (err: any) {
      return { status: 'offline', detail: err.message || 'Service is offline or unreachable.' };
    }
  },

  getActiveSyncCount: () => {
    return activeProgress.size;
  },

  getDownloadProgress: () => {
    if (activeProgress.size === 0) return 0;
    
    let total = 0;
    activeProgress.forEach(val => total += val.progress);
    return Math.round(total / activeProgress.size);
  },

  cancelAndClearItem: async (job: any) => {
    activeProgress.delete(job.id);
    pendingAuthChallenges.delete(job.id);
    if (job?.status !== 'DOWNLOADING' || !job?.source_reference) return;

    const endpoint = getFlacapiBaseUrl();
    if (!endpoint) return;

    const body = JSON.stringify({ itemId: job.source_reference });
    const headers = { 'Content-Type': 'application/json' };
    try {
      await fetch(`${endpoint}/api/v1/download/item/cancel`, { method: 'POST', headers, body });
      await fetch(`${endpoint}/api/v1/download/item/clear`, { method: 'POST', headers, body });
    } catch {
      // Best-effort remote cleanup when deleting a ledger row
    }
  },

  clearVerifiedExtension: (extensionId?: string) => {
    if (!extensionId) {
      flacapiService.clearPendingAuth();
      return;
    }
    const target = extensionId.trim().toLowerCase();
    for (const [id, ch] of pendingAuthChallenges.entries()) {
      const remaining = ch.pending_auth.filter((a: any) => String(a?.extension_id || '').toLowerCase() !== target);
      if (remaining.length === 0) {
        pendingAuthChallenges.delete(id);
      } else {
        ch.pending_auth = remaining;
      }
    }
    for (const info of activeProgress.values()) {
      if (info.pending_auth) {
        const remaining = info.pending_auth.filter((a: any) => String(a?.extension_id || '').toLowerCase() !== target);
        info.pending_auth = remaining.length > 0 ? remaining : undefined;
      }
    }
  },

  clearPendingAuth: (trackId?: string) => {
    if (!trackId) {
      pendingAuthChallenges.clear();
      for (const info of activeProgress.values()) {
        info.pending_auth = undefined;
      }
      return;
    }
    for (const [id, ch] of pendingAuthChallenges.entries()) {
      if (ch.trackId === trackId || ch.jobId === trackId) {
        pendingAuthChallenges.delete(id);
      }
    }
    for (const [id, info] of activeProgress.entries()) {
      if (info.trackId === trackId || id === trackId) {
        info.pending_auth = undefined;
      }
    }
  },

  getProgressMap: () => {
    const progressMap: Record<
      string,
      {
        jobId: string;
        original_filename: string;
        created_at: string;
        progress: number;
        bytes_received: number;
        bytes_total: number;
        speed_mbps: number;
        stage: string;
        is_downloading: boolean;
        status: string;
        pending_auth?: any[];
        error?: string;
      }
    > = {};
    const activeJobs = ledgerModel.getActiveFlacapiJobs();

    for (const job of activeJobs) {
      const trackId = job.source_channel; // track_id is stored in source_channel
      if (!trackId) continue;

      if (job.status === 'PENDING') {
        // Queue ingestion is finalizing/tagging/moving the file
        progressMap[trackId] = {
          jobId: job.id,
          original_filename: job.original_filename,
          created_at: job.created_at,
          progress: 100,
          bytes_received: job.file_size || 0,
          bytes_total: job.file_size || 0,
          speed_mbps: 0,
          stage: 'ingesting',
          is_downloading: true,
          status: 'finalizing'
        };
      } else if (job.status === 'DOWNLOADING') {
        const memProgress = activeProgress.get(job.id);
        progressMap[trackId] = {
          jobId: job.id,
          original_filename: job.original_filename,
          created_at: job.created_at,
          progress: memProgress ? memProgress.progress : 0,
          bytes_received: memProgress ? memProgress.bytes_received : 0,
          bytes_total: memProgress ? memProgress.bytes_total : 0,
          speed_mbps: memProgress ? memProgress.speed_mbps : 0,
          stage: memProgress ? memProgress.stage : '',
          is_downloading: true,
          status: memProgress ? memProgress.status : 'preparing',
          pending_auth: memProgress?.pending_auth,
          error: memProgress?.error
        };
      }
    }

    // Include recent verification challenges so Dashboard can present Verify Session even when Flacapi marked status='failed'
    const now = Date.now();
    for (const [id, challenge] of pendingAuthChallenges.entries()) {
      if (now - challenge.updatedAt > PENDING_AUTH_TTL_MS) {
        pendingAuthChallenges.delete(id);
        continue;
      }
      if (!progressMap[challenge.trackId]) {
        progressMap[challenge.trackId] = {
          jobId: challenge.jobId,
          original_filename: challenge.original_filename,
          created_at: challenge.created_at,
          progress: 0,
          bytes_received: 0,
          bytes_total: 0,
          speed_mbps: 0,
          stage: '',
          is_downloading: false,
          status: 'failed',
          pending_auth: challenge.pending_auth,
          error: challenge.error
        };
      }
    }

    return progressMap;
  }
};

export default flacapiService;
