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
const telegram_1 = require("telegram");
const sessions_1 = require("telegram/sessions");
const events_1 = require("telegram/events");
const telegramModel_1 = __importDefault(require("../models/telegramModel"));
const ledgerModel_1 = __importDefault(require("../models/ledgerModel"));
const ingestionQueue_1 = __importDefault(require("../queue/ingestionQueue"));
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const crypto = __importStar(require("crypto"));
const crypto_1 = require("crypto");
const STAGING_DIR = path.resolve(__dirname, '../../../staging');
const LIBRARY_DIR = path.resolve(__dirname, '../../../library');
// Auth Memory Store
const pendingClients = new Map();
let permanentClient = null;
const setupListener = (client) => {
    client.addEventHandler(async (event) => {
        const message = event.message;
        if (!message || !message.peerId)
            return;
        // Check if the chat is in our active channels
        const config = telegramModel_1.default.getConfig();
        if (!config || !config.active_channels)
            return;
        let activeChannels;
        try {
            activeChannels = JSON.parse(config.active_channels);
        }
        catch {
            return;
        }
        // MTProto peerId mapping is tricky, but let's just use chat ID checking
        const chat = await message.getChat();
        // Use BigInt or String ID comparison
        const incomingChatId = chat?.id?.toString();
        const channelConfig = activeChannels.find(ch => ch.channelId?.toString() === incomingChatId);
        if (!channelConfig)
            return;
        // Evaluate Phase 6 Quotas!
        if (channelConfig.limit && channelConfig.limit > 0) {
            const completedCount = ledgerModel_1.default.getCompletedCountForChannel(incomingChatId);
            if (completedCount >= channelConfig.limit) {
                console.log(`[Telegram Listener] Quota limit reached (${completedCount}/${channelConfig.limit}) for channel ${channelConfig.title || incomingChatId}. Skipping.`);
                return; // Immediately block without touching the network!
            }
        }
        // Is it a FLAC document?
        if (message.document && message.document.mimeType === "audio/flac") {
            const sourceReference = `tg_${message.id}`;
            // Duplicate Check via Ledger reference
            const existing = ledgerModel_1.default.checkExistsByReference(sourceReference);
            if (existing) {
                console.log(`[Telegram Listener] Skipping duplicate message ${sourceReference}.`);
                return;
            }
            console.log(`[Telegram Listener] Captured new FLAC from ${chat?.title || 'Unknown'}! Downloading...`);
            // Determine file name
            // Document attributes usually hold the file name
            let filename = 'telegram_audio.flac';
            for (const attr of message.document.attributes) {
                if (attr.className === 'DocumentAttributeFilename' && attr.fileName) {
                    filename = attr.fileName;
                }
            }
            const jobId = process.hrtime.bigint().toString() + (0, crypto_1.randomBytes)(4).toString('hex');
            const tempPath = path.join(STAGING_DIR, `${jobId}.flac`);
            try {
                const buffer = await client.downloadMedia(message);
                if (buffer) {
                    // Cryptographic Deduplication Phase!
                    // Unify Telegram streams with Local Uploads using identical SHA-256 signatures
                    const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
                    const existing = ledgerModel_1.default.checkExistsByHash(fileHash);
                    let isGhostRecord = false;
                    if (existing && existing.status !== 'FAILED') {
                        if (existing.status === 'COMPLETED' && existing.final_path) {
                            const absolutePath = path.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
                            if (!fs.existsSync(absolutePath)) {
                                console.log(`[Ghost Record Detected - Telegram] File ${existing.final_path} missing from disk. Permitting clean ingestion.`);
                                ledgerModel_1.default.deleteJob(existing.id);
                                isGhostRecord = true;
                            }
                        }
                        if (!isGhostRecord) {
                            console.log(`[Telegram Listener] Blocked duplicate file perfectly! SHA-256 hash already exists in ${existing.status} status.`);
                            return; // Silently drop the buffer, never writing to disk!
                        }
                    }
                    // If clean, proceed to staging
                    const jobId = process.hrtime.bigint().toString() + (0, crypto_1.randomBytes)(4).toString('hex');
                    const tempPath = path.join(STAGING_DIR, `${jobId}.flac`);
                    fs.writeFileSync(tempPath, buffer);
                    ledgerModel_1.default.createPendingJob(jobId, 'TELEGRAM', sourceReference, filename, incomingChatId || null, fileHash);
                    ingestionQueue_1.default.push({ jobId, filePath: tempPath, source: 'TELEGRAM' });
                    console.log(`[Telegram Listener] Safely ingested and queued job ${jobId}`);
                }
            }
            catch (err) {
                console.error(`[Telegram Listener] Failed to download media:`, err);
            }
        }
    }, new events_1.NewMessage({}));
};
const telegramService = {
    sendCode: async (phone, apiId, apiHash) => {
        const session = new sessions_1.StringSession("");
        const client = new telegram_1.TelegramClient(session, apiId, apiHash, { connectionRetries: 5 });
        await client.connect();
        const result = await client.sendCode({ apiId, apiHash }, phone);
        // Store in memory mapping via phone
        pendingClients.set(phone, client);
        return result.phoneCodeHash; // the hash needed for verify
    },
    verifyCode: async (phone, phoneCodeHash, code, apiId, apiHash) => {
        const client = pendingClients.get(phone);
        if (!client)
            throw new Error("No pending login session found for this phone number.");
        await client.invoke(new telegram_1.Api.auth.SignIn({
            phoneNumber: phone,
            phoneCodeHash,
            phoneCode: code
        }));
        const sessionString = client.session.save();
        // Wipe memory
        pendingClients.delete(phone);
        // Store to DB
        const currentConfig = telegramModel_1.default.getConfig();
        if (currentConfig) {
            telegramModel_1.default.updateSession(currentConfig.id, sessionString);
        }
        else {
            telegramModel_1.default.saveConfig(apiId.toString(), apiHash, sessionString);
        }
        // Set as active permanent client and attach listener
        permanentClient = client;
        setupListener(client);
        return { sessionString };
    },
    validateChannel: async (identifier) => {
        if (!permanentClient)
            throw new Error("Telegram client is not connected.");
        try {
            const entity = await permanentClient.getEntity(identifier);
            // Return stripped down data for safely saving to whitelist
            return {
                channelId: entity.id?.toString() || entity.className,
                accessHash: entity.accessHash?.toString() || null,
                title: entity.title || entity.username || 'Unknown Channel',
                className: entity.className
            };
        }
        catch (err) {
            throw new Error(`Channel not found or accessible: ${err.message}`);
        }
    },
    syncHistory: async (channelId) => {
        if (!permanentClient)
            throw new Error("Telegram client is not connected.");
        const config = telegramModel_1.default.getConfig();
        if (!config || !config.active_channels)
            throw new Error("No active channels configured.");
        let activeChannels = [];
        try {
            activeChannels = JSON.parse(config.active_channels);
        }
        catch { }
        const channelConfig = activeChannels.find(ch => ch.channelId?.toString() === channelId.toString());
        if (!channelConfig)
            throw new Error("Channel not in whitelist.");
        // Break away from the synchronous thread immediately (fire-and-forget sync)
        (async () => {
            try {
                console.log(`[Historical Sync] Starting deep sync for ${channelConfig.title || channelId}...`);
                // Ghost Record Cleanup: purge ledger entries whose files no longer exist on disk
                const completedJobs = ledgerModel_1.default.getCompletedJobsForChannel(channelId);
                let ghostsRemoved = 0;
                for (const job of completedJobs) {
                    if (job.final_path) {
                        const absolutePath = path.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
                        if (!fs.existsSync(absolutePath)) {
                            ledgerModel_1.default.deleteJob(job.id);
                            ghostsRemoved++;
                        }
                    }
                }
                // Also purge any entries already marked MISSING (by getLedger's ghost detection)
                const missingJobs = ledgerModel_1.default.getMissingJobsForChannel(channelId);
                for (const job of missingJobs) {
                    ledgerModel_1.default.deleteJob(job.id);
                    ghostsRemoved++;
                }
                if (ghostsRemoved > 0) {
                    console.log(`[Historical Sync] Purged ${ghostsRemoved} ghost/missing records.`);
                }
                let localCompletedCount = ledgerModel_1.default.getCompletedCountForChannel(channelId);
                const limit = channelConfig.limit || 0; // 0 = unlimited
                // Build InputPeer directly — bypasses GramJS's unreliable entity cache
                const parsedId = /^-?\d+$/.test(channelId) ? BigInt(channelId) : channelId;
                let inputPeer;
                if (channelConfig.accessHash) {
                    const accessHash = BigInt(channelConfig.accessHash);
                    if (channelConfig.className === 'Channel' || channelConfig.className === 'PeerChannel') {
                        inputPeer = new telegram_1.Api.InputPeerChannel({ channelId: parsedId, accessHash });
                    }
                    else if (channelConfig.className === 'User' || channelConfig.className === 'PeerUser') {
                        inputPeer = new telegram_1.Api.InputPeerUser({ userId: parsedId, accessHash });
                    }
                    else if (channelConfig.className === 'Chat' || channelConfig.className === 'PeerChat') {
                        inputPeer = new telegram_1.Api.InputPeerChat({ chatId: parsedId });
                    }
                }
                if (!inputPeer) {
                    // Last resort — try the high-level resolver
                    try {
                        const entity = await permanentClient.getEntity(parsedId);
                        inputPeer = await permanentClient.getInputEntity(entity);
                    }
                    catch (e) {
                        throw new Error(`Cannot resolve peer for channel ${channelId}. Try removing and re-adding.`);
                    }
                }
                // Direct MTProto pagination — completely bypasses iterMessages & its cache dependency
                let offsetId = 0;
                let hasMore = true;
                const BATCH_SIZE = 100;
                while (hasMore) {
                    if (limit > 0 && localCompletedCount >= limit) {
                        console.log(`[Historical Sync] Quota maxed out (${limit}) for ${channelConfig.title}. Halting early!`);
                        break;
                    }
                    const history = await permanentClient.invoke(new telegram_1.Api.messages.GetHistory({
                        peer: inputPeer,
                        offsetId,
                        offsetDate: 0,
                        addOffset: 0,
                        limit: BATCH_SIZE,
                        maxId: 0,
                        minId: 0,
                        hash: BigInt(0),
                    }));
                    const batch = history.messages || [];
                    if (batch.length === 0) {
                        hasMore = false;
                        break;
                    }
                    for (const message of batch) {
                        if (limit > 0 && localCompletedCount >= limit)
                            break;
                        if (message.media?.document && message.media.document.mimeType === "audio/flac") {
                            const sourceReference = `tg_${message.id}`;
                            if (ledgerModel_1.default.checkExistsByReference(sourceReference))
                                continue;
                            let filename = 'telegram_audio.flac';
                            for (const attr of (message.media.document.attributes || [])) {
                                if (attr.className === 'DocumentAttributeFilename' && attr.fileName) {
                                    filename = attr.fileName;
                                }
                            }
                            console.log(`[Historical Sync] Discovering historical FLAC: ${filename}...`);
                            const buffer = await permanentClient.downloadMedia(message);
                            if (!buffer)
                                continue;
                            const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
                            const existing = ledgerModel_1.default.checkExistsByHash(fileHash);
                            let isGhostRecord = false;
                            if (existing && existing.status !== 'FAILED') {
                                if (existing.status === 'COMPLETED' && existing.final_path) {
                                    const absolutePath = path.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
                                    if (!fs.existsSync(absolutePath)) {
                                        ledgerModel_1.default.deleteJob(existing.id);
                                        isGhostRecord = true;
                                    }
                                }
                                if (!isGhostRecord)
                                    continue;
                            }
                            const jobId = process.hrtime.bigint().toString() + (0, crypto_1.randomBytes)(4).toString('hex');
                            const tempPath = path.join(STAGING_DIR, `${jobId}.flac`);
                            fs.writeFileSync(tempPath, buffer);
                            ledgerModel_1.default.createPendingJob(jobId, 'TELEGRAM', sourceReference, filename, channelId, fileHash);
                            ingestionQueue_1.default.push({ jobId, filePath: tempPath, source: 'TELEGRAM' });
                            localCompletedCount++;
                        }
                    }
                    // Advance the pagination cursor to the oldest message in this batch
                    offsetId = batch[batch.length - 1].id;
                }
                console.log(`[Historical Sync] Completed historically traversing ${channelConfig.title}.`);
            }
            catch (err) {
                console.error(`[Historical Sync] Engine crashed:`, err);
            }
        })();
    },
    bootListener: async () => {
        const config = telegramModel_1.default.getConfig();
        if (config && config.session_string) {
            console.log('[Telegram Boot] Restoring existing MTProto Session...');
            const session = new sessions_1.StringSession(config.session_string);
            permanentClient = new telegram_1.TelegramClient(session, parseInt(config.api_id), config.api_hash, { connectionRetries: 5 });
            try {
                await permanentClient.connect();
                setupListener(permanentClient);
                console.log('[Telegram Boot] Background Listener actively monitoring whitelisted channels.');
            }
            catch (err) {
                console.error('[Telegram Boot] Failed to restore session.', err);
            }
        }
    }
};
exports.default = telegramService;
