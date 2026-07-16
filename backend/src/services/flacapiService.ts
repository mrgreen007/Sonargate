import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import ledgerModel from '../models/ledgerModel';
import settingsModel from '../models/settingsModel';
import ingestionQueue from '../queue/ingestionQueue';

const STAGING_DIR = path.resolve(__dirname, '../../../staging');
const LIBRARY_DIR = path.resolve(__dirname, '../../../library');

interface ProgressInfo {
  progress: number;
  trackId: string;
  status: string;
  pending_auth?: any[];
  error?: string;
}

const activeProgress = new Map<string, ProgressInfo>();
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
      const endpoint = settingsModel.getSetting('flacapi_endpoint');
      if (!endpoint) {
        isPolling = false;
        return;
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
      const res = await fetch(url);
      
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
      const errorMsg = data.error || 'Flacapi download failed';

      const hasAuth = data.pending_auth && data.pending_auth.length > 0;

      // Update progress state
      activeProgress.set(job.id, {
        progress,
        trackId: job.source_channel || '', // track_id was stored in source_channel
        status,
        pending_auth: hasAuth ? data.pending_auth : undefined,
        error: data.error
      });

      if (status === 'completed') {
        console.log(`[Flacapi Service] Job ${job.id} download completed on Flacapi server. Fetching file...`);
        await flacapiService.retrieveFinalizedFile(job, endpoint);
      } else if (status === 'failed') {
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
        throw new Error(`Failed to download binary file: HTTP ${fileRes.status} ${fileRes.statusText}`);
      }

      // Read Content-Disposition for filename
      const disposition = fileRes.headers.get('content-disposition');
      let originalFilename = job.original_filename || 'downloaded_track.flac';
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match && match[1]) {
          originalFilename = match[1];
        }
      }

      // Stream to temp staging file
      const buffer = await fileRes.arrayBuffer();
      fs.writeFileSync(tempPath, Buffer.from(buffer));

      // Calculate SHA-256 hash for deduplication
      const fileHash = await new Promise<string>((resolve, reject) => {
        const hashSum = crypto.createHash('sha256');
        const stream = fs.createReadStream(tempPath);
        stream.on('data', chunk => hashSum.update(chunk));
        stream.on('end', () => resolve(hashSum.digest('hex')));
        stream.on('error', reject);
      });

      // Deduplication check (Tier 2)
      const existingByRef = ledgerModel.checkExistsByReference(fileHash);
      const existingByHash = ledgerModel.checkExistsByHash(fileHash);
      const existing = existingByRef || existingByHash;

      let isGhostRecord = false;
      if (existing && existing.status !== 'FAILED') {
        if (existing.status === 'COMPLETED' && existing.final_path) {
          const absolutePath = path.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
          if (!fs.existsSync(absolutePath)) {
            console.log(`[Ghost Record Detected - Flacapi] File ${existing.final_path} missing from disk. Permitting clean ingestion.`);
            ledgerModel.deleteJob(existing.id);
            isGhostRecord = true;
          }
        }
        
        if (!isGhostRecord) {
          console.warn(`[Flacapi Service] Duplicate detected for job ${job.id} (Hash: ${fileHash}). Discarding file.`);
          if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
          ledgerModel.updateJobStatus(job.id, 'FAILED', null, 'Duplicate file: already exists in library or staging.');
          activeProgress.delete(job.id);
          return;
        }
      }

       // Rename temp file to UUID + correct extension in STAGING_DIR
      const ext = path.extname(originalFilename) || '.flac';
      const finalStagingPath = path.join(STAGING_DIR, `${job.id}${ext}`);
      
      fs.renameSync(tempPath, finalStagingPath);
      const stats = fs.statSync(finalStagingPath);

      // Extract ISRC from original_filename placeholder if present to store it in source_reference permanently
      let isrc: string | null = null;
      if (job.original_filename && job.original_filename.startsWith('ISRC: ')) {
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
      const endpoint = settingsModel.getSetting('flacapi_endpoint');
      if (!endpoint) {
        return { status: 'offline', detail: 'Flacapi endpoint is not configured in settings.' };
      }

      const res = await fetch(`${endpoint}/health`);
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

  getProgressMap: () => {
    const progressMap: Record<string, { jobId: string; original_filename: string; created_at: string; progress: number; is_downloading: boolean; status: string; pending_auth?: any[]; error?: string }> = {};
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
          is_downloading: true,
          status: memProgress ? memProgress.status : 'preparing',
          pending_auth: memProgress?.pending_auth,
          error: memProgress?.error
        };
      }
    }
    return progressMap;
  }
};

export default flacapiService;
