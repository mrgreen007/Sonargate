import { Request, Response } from 'express';
import crypto from 'crypto';
import ledgerModel from '../models/ledgerModel';
import flacapiService, {
  FLACAPI_DOWNLOAD_PROVIDERS,
  FLACAPI_DOWNLOAD_PROVIDER_SET,
  FLACAPI_ITEM_ID_REGEX,
  extractFlacapiErrorMessage,
  getFlacapiBaseUrl
} from '../services/flacapiService';
import { isGhostRecord } from '../services/dedupService';

const proxyFlacapiPost = async (apiPath: string, body: unknown, res: Response | any, fallbackErr: string) => {
  const endpoint = getFlacapiBaseUrl();
  if (!endpoint) {
    return res.status(400).json({ error: 'Flacapi endpoint is not configured in settings.' });
  }

  const response = await fetch(`${endpoint}${apiPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const msg = await extractFlacapiErrorMessage(response, `${fallbackErr}: ${response.statusText}`);
    return res.status(response.status).json({ error: msg });
  }

  const data = await response.json();
  return res.json(data);
};

const escapeHtml = (str: string): string =>
  str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const renderCallbackHtml = (ok: boolean, message: string): string => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Sonargate Auth Callback</title></head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#0b0f1a;color:#e5e7eb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
  <div style="max-width:460px;padding:28px;border-radius:12px;background:#131a2a;border:1px solid rgba(255,255,255,0.1);text-align:center">
    <h2 style="margin:0 0 10px 0;color:${ok ? '#34d399' : '#f87171'}">${ok ? 'Session Verified' : 'Verification Failed'}</h2>
    <p style="margin:0 0 18px 0;color:#cbd5e1;font-size:0.95rem;line-height:1.45">${escapeHtml(message)}</p>
    <p style="margin:0;color:#94a3b8;font-size:0.82rem">You can close this tab and return to Sonargate.</p>
  </div>
</body>
</html>`;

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
      await proxyFlacapiPost('/api/v1/search', req.body, res, 'Flacapi search failed');
    } catch (err: any) {
      console.error('Flacapi Search Error:', err);
      res.status(500).json({ error: err.message || 'Failed to search via Flacapi.' });
    }
  },

  checkAvailability: async (req: Request | any, res: Response | any) => {
    try {
      const spotifyId = typeof req.body?.spotifyId === 'string' ? req.body.spotifyId.trim() : '';
      const isrc = typeof req.body?.isrc === 'string' ? req.body.isrc.trim() : '';
      if (!spotifyId && !isrc) {
        return res.status(400).json({ error: 'Either spotifyId or isrc is required.' });
      }
      await proxyFlacapiPost('/api/v1/catalog/availability', { spotifyId, isrc }, res, 'Flacapi availability check failed');
    } catch (err: any) {
      console.error('Flacapi Availability Error:', err);
      res.status(500).json({ error: err.message || 'Failed to check catalog availability.' });
    }
  },

  resolveUrl: async (req: Request | any, res: Response | any) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        return res.status(400).json({ error: 'url is required.' });
      }
      await proxyFlacapiPost('/api/v1/catalog/resolve-url', { url }, res, 'Flacapi URL resolution failed');
    } catch (err: any) {
      console.error('Flacapi Resolve URL Error:', err);
      res.status(500).json({ error: err.message || 'Failed to resolve URL via Flacapi.' });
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
      const endpoint = getFlacapiBaseUrl();
      if (!endpoint) {
        return res.status(400).json({ error: 'Flacapi endpoint is not configured in settings.' });
      }

      const cleanIsrc = typeof req.body?.isrc === 'string' ? req.body.isrc.trim() : '';
      const cleanTrackName = typeof req.body?.track_name === 'string' ? req.body.track_name.trim() : '';
      const cleanArtistName = typeof req.body?.artist_name === 'string' ? req.body.artist_name.trim() : '';
      const cleanAlbumName = typeof req.body?.album_name === 'string' ? req.body.album_name.trim() : '';
      const rawService = typeof req.body?.service === 'string' ? req.body.service.trim().toLowerCase() : '';
      const rawItemId = typeof req.body?.item_id === 'string' ? req.body.item_id.trim() : '';
      const quality = typeof req.body?.quality === 'string' && req.body.quality.trim() ? req.body.quality.trim() : 'LOSSLESS';
      const trackId = req.body?.track_id ? String(req.body.track_id) : '';

      if (!cleanIsrc && (!cleanTrackName || !cleanArtistName)) {
        return res.status(400).json({ error: 'Either isrc or both track_name and artist_name are required for download.' });
      }

      if (rawService && !FLACAPI_DOWNLOAD_PROVIDER_SET.has(rawService)) {
        return res.status(400).json({
          error: `Invalid Provider: '${rawService}' is not a supported Flacapi v2 download provider (${FLACAPI_DOWNLOAD_PROVIDERS.join(', ')}).`
        });
      }

      if (rawItemId && !FLACAPI_ITEM_ID_REGEX.test(rawItemId)) {
        return res.status(400).json({ error: "Invalid Parameter: item_id must match ^[a-zA-Z0-9_-]{1,128}$." });
      }

      // Check Duplicates in Ledger before initiating download (allow Hi-Res upgrade if existing is < 24-bit)
      let existing = cleanIsrc ? ledgerModel.checkExistsByIsrc(cleanIsrc) : null;
      if (!existing && cleanArtistName && cleanTrackName) {
        const sigMatches = ledgerModel.findByTrackSignature(cleanArtistName, cleanAlbumName || null, cleanTrackName, null);
        existing = sigMatches[0] || null;
      }

      if (existing && existing.status !== 'FAILED' && existing.status !== 'MISSING' && !isGhostRecord(existing)) {
        const isHiResUpgradeAttempt =
          (quality === 'HI_RES_LOSSLESS' || quality === 'HI_RES') &&
          existing.status === 'COMPLETED' &&
          (!existing.bits_per_sample || Number(existing.bits_per_sample) < 24);

        if (!isHiResUpgradeAttempt) {
          return res.status(409).json({ error: 'Track is already being processed or exists in the library.' });
        }
      }

      // Flacapi v2 download/strategy payload (all downloads run through Mornye JS extensions)
      const payload: Record<string, any> = {
        quality,
        use_fallback: req.body?.use_fallback ?? true,
        conversion_strategy: 'FORCE_FLAC',
        embed_metadata: req.body?.embed_metadata ?? true,
        embed_lyrics: req.body?.embed_lyrics ?? true
      };
      if (cleanIsrc) payload.isrc = cleanIsrc;
      if (cleanTrackName) payload.track_name = cleanTrackName;
      if (cleanArtistName) payload.artist_name = cleanArtistName;
      if (cleanAlbumName) payload.album_name = cleanAlbumName;
      if (rawService) payload.service = rawService;
      if (rawItemId) payload.item_id = rawItemId;

      const label = cleanIsrc || `${cleanArtistName} - ${cleanTrackName}`;
      console.log(`[Flacapi Controller] Dispatching v2 download for ${label} (Quality: ${quality}${rawService ? `, Service: ${rawService}` : ''})`);
      const response = await fetch(`${endpoint}/api/v1/download/strategy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const msg = await extractFlacapiErrorMessage(response, `Flacapi download failed: ${response.statusText}`);
        return res.status(response.status).json({ error: msg });
      }

      const data = (await response.json()) as any;
      const itemId = data.itemId;

      if (!itemId) {
        throw new Error('Flacapi server did not return a valid tracking itemId.');
      }

      if (trackId) {
        flacapiService.clearPendingAuth(trackId);
      }

      // Generate local Job UUID
      const jobId = crypto.randomUUID();
      const placeholderName =
        cleanArtistName && cleanTrackName ? `${cleanArtistName} - ${cleanTrackName}.flac` : `ISRC: ${cleanIsrc}`;

      // Create a DOWNLOADING ledger record (track_id mapped to source_channel for UI progress tracking)
      ledgerModel.createPendingJob(jobId, 'FLACAPI', itemId, placeholderName, trackId || null, null, null, cleanIsrc || null);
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
      const endpoint = getFlacapiBaseUrl();
      if (!endpoint) {
        return res.status(400).json({ error: 'Flacapi endpoint is not configured in settings.' });
      }

      const pickStr = (a: unknown, b: unknown): string | undefined =>
        typeof a === 'string' && a.trim() ? a.trim() : typeof b === 'string' && b.trim() ? b.trim() : undefined;

      const payload = {
        url: pickStr(req.body?.url, req.query?.url),
        grant: pickStr(req.body?.grant, req.query?.grant),
        code: pickStr(req.body?.code, req.query?.code),
        state: pickStr(req.body?.state, req.query?.state)
      };

      console.log(
        `[Flacapi Callback] Received ${req.method} callback (state=${payload.state || 'none'}, hasUrl=${Boolean(payload.url)}, hasGrant=${Boolean(payload.grant)}, hasCode=${Boolean(payload.code)}) -> forwarding to ${endpoint}/api/v1/auth/callback`
      );
      const response = await fetch(`${endpoint}/api/v1/auth/callback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = (await response.json().catch(() => ({}))) as any;
      const wantsHtml = req.method === 'GET' && String(req.headers.accept || '').includes('text/html');

      if (!response.ok) {
        const errMsg = data?.message || data?.error || response.statusText || 'Verification failed.';
        console.warn(`[Flacapi Callback] Verification failed (HTTP ${response.status}): ${errMsg}`);
        if (wantsHtml) {
          return res.status(response.status).type('html').send(renderCallbackHtml(false, errMsg));
        }
        return res.status(response.status).json({ error: errMsg, ...data });
      }

      const msgMatch = typeof data?.message === 'string' ? data.message.match(/extension\s+'([^']+)'/i) : null;
      const verifiedExtId = msgMatch?.[1] || payload.state;
      console.log(`[Flacapi Callback] Verified session successfully (extension=${verifiedExtId || 'unknown'})`);
      flacapiService.clearVerifiedExtension(verifiedExtId);

      if (wantsHtml) {
        return res.status(200).type('html').send(renderCallbackHtml(true, data?.message || 'Session keys verified successfully.'));
      }
      res.json(data);
    } catch (err: any) {
      console.error('Flacapi Auth Callback Error:', err);
      res.status(500).json({ error: err.message || 'Failed to authenticate via Flacapi.' });
    }
  }
};

export default flacapiController;
