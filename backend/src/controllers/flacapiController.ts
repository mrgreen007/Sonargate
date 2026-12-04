import { Request, Response } from 'express';
import crypto from 'crypto';
import settingsModel from '../models/settingsModel';
import ledgerModel from '../models/ledgerModel';
import flacapiService from '../services/flacapiService';
import { isGhostRecord } from '../services/dedupService';

const flacapiController = {
  health: async (req: Request | any, res: Response | any) => {
    try {
      const healthStatus = await flacapiService.checkHealth();
      res.json(healthStatus);
    } catch (err: any) {
      console.error('Flacapi Health Check Error:', err);
      res.status(500).json({ status: 'offline', error: err.message || 'Failed to fetch flacapi health.' });
    }
  },

  search: async (req: Request | any, res: Response | any) => {
    try {
      const endpoint = settingsModel.getSetting('flacapi_endpoint');
      if (!endpoint) {
        return res.status(400).json({ error: 'Flacapi endpoint is not configured in settings.' });
      }

      const response = await fetch(`${endpoint}/api/v1/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body)
      });

      if (!response.ok) {
        throw new Error(`Flacapi search failed: ${response.statusText}`);
      }

      const data = await response.json();
      res.json(data);
    } catch (err: any) {
      console.error('Flacapi Search Error:', err);
      res.status(500).json({ error: err.message || 'Failed to search via Flacapi.' });
    }
  },

  progress: async (req: Request | any, res: Response | any) => {
    try {
      const progressMap = flacapiService.getProgressMap();
      res.json(progressMap);
    } catch (err: any) {
      console.error('Flacapi Progress Fetch Error:', err);
      res.status(500).json({ error: err.message || 'Failed to fetch progress.' });
    }
  },

  download: async (req: Request | any, res: Response | any) => {
    try {
      const endpoint = settingsModel.getSetting('flacapi_endpoint');
      if (!endpoint) {
        return res.status(400).json({ error: 'Flacapi endpoint is not configured in settings.' });
      }

      const { isrc, quality, track_id } = req.body;
      if (!isrc) {
        return res.status(400).json({ error: 'ISRC parameter is required for download.' });
      }

      // Check Duplicates in Ledger before initiating download (allow Hi-Res upgrade if existing is < 24-bit)
      const existing = ledgerModel.checkExistsByIsrc(isrc);

      if (existing && existing.status !== 'FAILED' && existing.status !== 'MISSING' && !isGhostRecord(existing)) {
        const requestedQuality = quality || 'LOSSLESS';
        const isHiResUpgradeAttempt =
          requestedQuality === 'HI_RES_LOSSLESS' &&
          existing.status === 'COMPLETED' &&
          (!existing.bits_per_sample || Number(existing.bits_per_sample) < 24);

        if (!isHiResUpgradeAttempt) {
          return res.status(409).json({ error: 'File with this ISRC is already being processed or exists in the library.' });
        }
      }

      // Payload to send to Flacapi server
      const payload = {
        isrc,
        quality: quality || 'LOSSLESS',
        use_extensions: true,
        conversion_strategy: 'FORCE_FLAC'
      };

      console.log(`[Flacapi Controller] Dispatching download for ISRC: ${isrc} (Quality: ${payload.quality})`);
      const response = await fetch(`${endpoint}/api/v1/download/strategy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as any;
        throw new Error(errData.error || `Flacapi download failed: ${response.statusText}`);
      }

      const data = (await response.json()) as any;
      const itemId = data.itemId;
      
      if (!itemId) {
        throw new Error('Flacapi server did not return a valid tracking itemId.');
      }

      // Generate local Job UUID
      const jobId = crypto.randomUUID();

      // Create a DOWNLOADING ledger record
      // Storing ISRC as the placeholder filename, we will update it once the download finishes and we parse the actual filename.
      // track_id from frontend is mapped to source_channel for mapping progress
      ledgerModel.createPendingJob(jobId, 'FLACAPI', itemId, `ISRC: ${isrc}`, track_id || null, null, null, isrc);
      ledgerModel.updateJobStatus(jobId, 'DOWNLOADING', null, null);

      console.log(`[Flacapi Controller] Successfully registered DOWNLOADING job ${jobId} (Ref: ${itemId})`);

      res.status(202).json({ 
        success: true,
        message: 'Download dispatched to background poller.',
        jobId,
        itemId
      });

    } catch (err: any) {
      console.error('Flacapi Download Error:', err);
      res.status(500).json({ error: err.message || 'Failed to initiate download via Flacapi.' });
    }
  },

  authCallback: async (req: Request | any, res: Response | any) => {
    try {
      const endpoint = settingsModel.getSetting('flacapi_endpoint');
      if (!endpoint) {
        return res.status(400).json({ error: 'Flacapi endpoint is not configured in settings.' });
      }

      console.log(`[Flacapi Controller] Proxying auth callback to Flacapi server...`);
      const response = await fetch(`${endpoint}/api/v1/auth/callback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body)
      });

      const data = await response.json();
      if (!response.ok) {
        return res.status(response.status).json(data);
      }
      res.json(data);
    } catch (err: any) {
      console.error('Flacapi Auth Callback Error:', err);
      res.status(500).json({ error: err.message || 'Failed to authenticate via Flacapi.' });
    }
  }
};

export default flacapiController;
