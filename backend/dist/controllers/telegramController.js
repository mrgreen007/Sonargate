"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const telegramService_1 = __importDefault(require("../services/telegramService"));
const telegramModel_1 = __importDefault(require("../models/telegramModel"));
const ledgerModel_1 = __importDefault(require("../models/ledgerModel"));
const LIBRARY_DIR = path.resolve(__dirname, '../../../library');
const telegramController = {
    // Config Status
    getStatus: async (req, res) => {
        try {
            const config = telegramModel_1.default.getConfig();
            let enrichedChannels = [];
            if (config && config.active_channels) {
                try {
                    const channels = JSON.parse(config.active_channels);
                    enrichedChannels = channels.map((ch) => {
                        // Ghost cleanup: mark COMPLETED entries as MISSING if files are gone
                        const completedJobs = ledgerModel_1.default.getCompletedJobsForChannel(ch.channelId);
                        for (const job of completedJobs) {
                            if (job.final_path) {
                                const absolutePath = path.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
                                if (!fs.existsSync(absolutePath)) {
                                    ledgerModel_1.default.updateJobStatus(job.id, 'MISSING', job.final_path, 'File deleted from library');
                                }
                            }
                        }
                        return {
                            ...ch,
                            completedCount: ledgerModel_1.default.getCompletedCountForChannel(ch.channelId)
                        };
                    });
                }
                catch (e) { }
            }
            // Only return true if session string exists
            res.json({
                active: !!(config && config.session_string),
                api_id: config ? config.api_id : '',
                active_channels: JSON.stringify(enrichedChannels)
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    },
    // Add/Remove Channels from Whitelist
    manageChannels: async (req, res) => {
        try {
            const { action, channelIdentifier, limit } = req.body;
            const config = telegramModel_1.default.getConfig();
            if (!config || !config.session_string)
                return res.status(400).json({ error: "Telegram not connected." });
            let activeChannels = [];
            try {
                activeChannels = JSON.parse(config.active_channels || '[]');
            }
            catch (e) { }
            // Helper to enrich channels with live progress for the frontend
            const enrichChannels = (channels) => channels.map((ch) => ({
                ...ch,
                completedCount: ledgerModel_1.default.getCompletedCountForChannel(ch.channelId)
            }));
            if (action === 'add') {
                const validated = await telegramService_1.default.validateChannel(channelIdentifier);
                if (!activeChannels.find(c => c.channelId === validated.channelId)) {
                    // Embed quota explicitly. 0 means unlimited.
                    validated.limit = limit && !isNaN(parseInt(limit)) ? parseInt(limit) : 0;
                    activeChannels.push(validated);
                }
                telegramModel_1.default.updateActiveChannels(config.id, JSON.stringify(activeChannels));
                return res.json({ message: "Channel verified and added.", channels: enrichChannels(activeChannels) });
            }
            else if (action === 'remove') {
                activeChannels = activeChannels.filter(c => c.channelId !== channelIdentifier && c.title !== channelIdentifier && c.className !== channelIdentifier);
                telegramModel_1.default.updateActiveChannels(config.id, JSON.stringify(activeChannels));
                return res.json({ message: "Channel removed.", channels: enrichChannels(activeChannels) });
            }
            else if (action === 'update_limit') {
                const idx = activeChannels.findIndex(c => c.channelId === channelIdentifier);
                if (idx > -1) {
                    activeChannels[idx].limit = limit && !isNaN(parseInt(limit)) ? parseInt(limit) : 0;
                    telegramModel_1.default.updateActiveChannels(config.id, JSON.stringify(activeChannels));
                    return res.json({ message: "Quota successfully updated.", channels: enrichChannels(activeChannels) });
                }
                else {
                    return res.status(404).json({ error: "Channel not found in whitelist." });
                }
            }
            else if (action === 'sync_history') {
                await telegramService_1.default.syncHistory(channelIdentifier);
                return res.json({ message: "Deep historical sync started in background.", channels: enrichChannels(activeChannels) });
            }
            res.status(400).json({ error: "Invalid action." });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    },
    // Auth Step 1
    sendCode: async (req, res) => {
        try {
            const { phone, apiId, apiHash } = req.body;
            if (!phone || !apiId || !apiHash)
                return res.status(400).json({ error: "Missing parameters" });
            const phoneCodeHash = await telegramService_1.default.sendCode(phone, parseInt(apiId, 10), apiHash);
            res.json({ message: "Code sent", phoneCodeHash });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    },
    // Auth Step 2
    verifyCode: async (req, res) => {
        try {
            const { phone, phoneCodeHash, code, apiId, apiHash } = req.body;
            if (!phone || !phoneCodeHash || !code)
                return res.status(400).json({ error: "Missing parameters" });
            await telegramService_1.default.verifyCode(phone, phoneCodeHash, code, parseInt(apiId, 10), apiHash);
            res.json({ message: "Login successful. Session persisted." });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    }
};
exports.default = telegramController;
