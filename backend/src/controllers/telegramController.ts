import { Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import telegramService from '../services/telegramService';
import telegramModel from '../models/telegramModel';
import ledgerModel from '../models/ledgerModel';

const LIBRARY_DIR = path.resolve(__dirname, '../../../library');

const telegramController = {
  // Config Status
  getStatus: async (req: Request | any, res: Response | any) => {
    try {
      const config = telegramModel.getConfig();
      
      let enrichedChannels: any[] = [];
      if (config && config.active_channels) {
         try {
             const channels = JSON.parse(config.active_channels);
             enrichedChannels = channels.map((ch: any) => {
                 // Ghost cleanup: mark COMPLETED entries as MISSING if files are gone
                 const completedJobs = ledgerModel.getCompletedJobsForChannel(ch.channelId);
                 for (const job of completedJobs) {
                   if (job.final_path) {
                     const absolutePath = path.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
                     if (!fs.existsSync(absolutePath)) {
                       ledgerModel.updateJobStatus(job.id, 'MISSING', job.final_path, 'File deleted from library');
                     }
                   }
                 }
                 return {
                     ...ch,
                     completedCount: ledgerModel.getCompletedCountForChannel(ch.channelId),
                     isSyncing: telegramService.isSyncing(ch.channelId)
                 };
             });
         } catch(_e) { /* ignore parse error */ }
      }

      // Only return true if session string exists
      res.json({
         active: !!(config && config.session_string),
         api_id: config ? config.api_id : '',
         active_channels: JSON.stringify(enrichedChannels)
      });
    } catch(err: any) {
      res.status(500).json({ error: err.message });
    }
  },

  // Add/Remove Channels from Whitelist
  manageChannels: async (req: Request | any, res: Response | any) => {
    try {
      const { action, channelIdentifier, limit } = req.body;
      const config = telegramModel.getConfig();
      if (!config || !config.session_string) return res.status(400).json({ error: "Telegram not connected." });
      
      let activeChannels: any[] = [];
      try { activeChannels = JSON.parse(config.active_channels || '[]'); } catch(_e) { /* ignore parse error */ }

      // Helper to enrich channels with live progress for the frontend
      const enrichChannels = (channels: any[]) => channels.map((ch: any) => ({
          ...ch,
          completedCount: ledgerModel.getCompletedCountForChannel(ch.channelId),
          isSyncing: telegramService.isSyncing(ch.channelId)
      }));

      if (action === 'add') {
         const validated = await telegramService.validateChannel(channelIdentifier);
         if (!activeChannels.find(c => c.channelId === validated.channelId)) {
            // Embed quota explicitly. 0 means unlimited.
            (validated as any).limit = limit && !isNaN(parseInt(limit)) ? parseInt(limit) : 0;
            activeChannels.push(validated);
         }
         telegramModel.updateActiveChannels(config.id, JSON.stringify(activeChannels));
         return res.json({ message: "Channel verified and added.", channels: enrichChannels(activeChannels) });
      } else if (action === 'remove') {
         activeChannels = activeChannels.filter(c => c.channelId !== channelIdentifier && c.title !== channelIdentifier && c.className !== channelIdentifier);
         telegramModel.updateActiveChannels(config.id, JSON.stringify(activeChannels));
         return res.json({ message: "Channel removed.", channels: enrichChannels(activeChannels) });
      } else if (action === 'update_limit') {
         const idx = activeChannels.findIndex(c => c.channelId === channelIdentifier);
         if (idx > -1) {
            activeChannels[idx].limit = limit && !isNaN(parseInt(limit)) ? parseInt(limit) : 0;
            telegramModel.updateActiveChannels(config.id, JSON.stringify(activeChannels));
            return res.json({ message: "Quota successfully updated.", channels: enrichChannels(activeChannels) });
         } else {
            return res.status(404).json({ error: "Channel not found in whitelist." });
         }
      } else if (action === 'sync_history') {
         if (telegramService.isSyncing(channelIdentifier)) {
            return res.status(400).json({ error: "Sync already in progress for this channel." });
         }
         await telegramService.syncHistory(channelIdentifier);
         return res.json({ message: "Deep historical sync started in background.", channels: enrichChannels(activeChannels) });
      } else if (action === 'abort_sync') {
         telegramService.abortSync(channelIdentifier);
         return res.json({ message: "Sync abortion signal sent.", channels: enrichChannels(activeChannels) });
      }
      
      res.status(400).json({ error: "Invalid action." });
    } catch(err: any) {
      res.status(500).json({ error: err.message });
    }
  },

  // Auth Step 1
  sendCode: async (req: Request | any, res: Response | any) => {
    try {
      const { phone, apiId, apiHash } = req.body;
      if (!phone || !apiId || !apiHash) return res.status(400).json({ error: "Missing parameters" });

      const phoneCodeHash = await telegramService.sendCode(phone, parseInt(apiId, 10), apiHash);
      res.json({ message: "Code sent", phoneCodeHash });
    } catch(err: any) {
      res.status(500).json({ error: err.message });
    }
  },

  // Auth Step 2
  verifyCode: async (req: Request | any, res: Response | any) => {
    try {
      const { phone, phoneCodeHash, code, apiId, apiHash } = req.body;
      if (!phone || !phoneCodeHash || !code) return res.status(400).json({ error: "Missing parameters" });

      await telegramService.verifyCode(phone, phoneCodeHash, code, parseInt(apiId, 10), apiHash);
      res.json({ message: "Login successful. Session persisted." });
    } catch(err: any) {
      res.status(500).json({ error: err.message });
    }
  }
};

export default telegramController;
