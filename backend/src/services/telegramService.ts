import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions";
import { NewMessage } from "telegram/events";
import telegramModel from "../models/telegramModel";
import ledgerModel from "../models/ledgerModel";
import ingestionQueue from "../queue/ingestionQueue";
import db from "../models/db";
import * as path from "path";
import * as fs from "fs";
import * as crypto from "crypto";
import { randomBytes } from "crypto";

const STAGING_DIR = path.resolve(__dirname, '../../../staging');
const LIBRARY_DIR = path.resolve(__dirname, '../../../library');

// Auth Memory Store
const pendingClients = new Map<string, TelegramClient>();
let permanentClient: TelegramClient | null = null;
const activeSyncs = new Set<string>();
const activeProgress = new Map<string, number>();

const setupListener = (client: TelegramClient) => {
  client.addEventHandler(async (event: any) => {
    const message = event.message;
    if (!message || !message.peerId) return;

    // Check if the chat is in our active channels
    const config = telegramModel.getConfig();
    if (!config || !config.active_channels) return;
    
    let activeChannels: any[];
    try {
      activeChannels = JSON.parse(config.active_channels);
    } catch { return; }

    // MTProto peerId mapping is tricky, but let's just use chat ID checking
    const chat = await message.getChat();
    // Use BigInt or String ID comparison
    const incomingChatId = chat?.id?.toString();
    
    const channelConfig = activeChannels.find(ch => ch.channelId?.toString() === incomingChatId);
    if (!channelConfig) return;

    // Evaluate Phase 6 Quotas!
    if (channelConfig.limit && channelConfig.limit > 0) {
      const completedCount = ledgerModel.getCompletedCountForChannel(incomingChatId as string);
      if (completedCount >= channelConfig.limit) {
         console.log(`[Telegram Listener] Quota limit reached (${completedCount}/${channelConfig.limit}) for channel ${channelConfig.title || incomingChatId}. Skipping.`);
         return; // Immediately block without touching the network!
      }
    }

    // Is it a FLAC document?
    if (message.document && message.document.mimeType === "audio/flac") {
      const sourceReference = `tg_${message.id}`;
      
      // Duplicate Check via Ledger reference
      const existing = ledgerModel.checkExistsByReference(sourceReference);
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

      // 1. Early Registration (Tier 1 Deduplication)
      const jobId = process.hrtime.bigint().toString() + randomBytes(4).toString('hex');
      ledgerModel.createPendingJob(jobId, 'TELEGRAM', sourceReference, filename, incomingChatId || null, null, Number(message.document.size));
      // Explicitly set status to DOWNLOADING (since createPendingJob defaults to PENDING)
      ledgerModel.updateJobStatus(jobId, 'DOWNLOADING', null, null);

      try {
        const buffer = await client.downloadMedia(message, {
          progressCallback: (received, total) => {
             if (total) {
               const progress = Math.round((Number(received) / Number(total)) * 100);
               activeProgress.set(jobId, progress);
             }
          }
        });

        if (buffer) {
          // Cryptographic Deduplication Phase (Tier 2)!
          const fileHash = crypto.createHash('sha256').update(buffer as Buffer).digest('hex');
          const existing = ledgerModel.checkExistsByHash(fileHash);
          
          let isGhostRecord = false;
          if (existing && existing.status !== 'FAILED') {
            if (existing.status === 'COMPLETED' && existing.final_path) {
              const absolutePath = path.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
              if (!fs.existsSync(absolutePath)) {
                 console.log(`[Ghost Record Detected - Telegram] File ${existing.final_path} missing from disk. Permitting clean ingestion.`);
                 ledgerModel.deleteJob(existing.id);
                 isGhostRecord = true;
              }
            }
            if (!isGhostRecord) {
               console.log(`[Telegram Listener] Blocked duplicate file perfectly! SHA-256 hash already exists in ${existing.status} status.`);
               ledgerModel.deleteJob(jobId); // Cleanup early registration
               activeProgress.delete(jobId);
               return; 
            }
          }

          // If clean, proceed to staging
          const tempPath = path.join(STAGING_DIR, `${jobId}.flac`);
          fs.writeFileSync(tempPath, buffer);
          
          // Update ledger to PENDING and fill in the hash
          // Wait, I should update the method to allow hash update or just call updateStatus
          // Let's use db direct for hash since updateJobStatus doesn't support it
          db.prepare("UPDATE ledger SET status = 'PENDING', content_hash = ? WHERE id = ?").run(fileHash, jobId);

          activeProgress.delete(jobId);
          ingestionQueue.push({ jobId, filePath: tempPath, source: 'TELEGRAM' });
          console.log(`[Telegram Listener] Safely ingested and queued job ${jobId}`);
        }
      } catch (err) {
        console.error(`[Telegram Listener] Failed to download media:`, err);
        ledgerModel.updateJobStatus(jobId, 'FAILED', null, `Download failed: ${err}`);
        activeProgress.delete(jobId);
      }
    }
  }, new NewMessage({}));
};

const telegramService = {
  sendCode: async (phone: string, apiId: number, apiHash: string) => {
    const session = new StringSession("");
    const client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 5 });
    await client.connect();

    const result = await client.sendCode(
      { apiId, apiHash },
      phone
    );
    
    // Store in memory mapping via phone
    pendingClients.set(phone, client);
    return result.phoneCodeHash; // the hash needed for verify
  },

  verifyCode: async (phone: string, phoneCodeHash: string, code: string, apiId: number, apiHash: string) => {
    const client = pendingClients.get(phone);
    if (!client) throw new Error("No pending login session found for this phone number.");

    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: phone,
        phoneCodeHash,
        phoneCode: code
      })
    );

    const sessionString = client.session.save() as unknown as string;
    
    // Wipe memory
    pendingClients.delete(phone);
    
    // Store to DB
    const currentConfig = telegramModel.getConfig();
    if (currentConfig) {
      telegramModel.updateSession(currentConfig.id, sessionString);
    } else {
      telegramModel.saveConfig(apiId.toString(), apiHash, sessionString);
    }

    // Set as active permanent client and attach listener
    permanentClient = client;
    setupListener(client);

    return { sessionString };
  },

  validateChannel: async (identifier: string) => {
    if (!permanentClient) throw new Error("Telegram client is not connected.");
    
    try {
       const entity = await permanentClient.getEntity(identifier);
       // Return stripped down data for safely saving to whitelist
       return {
         channelId: entity.id?.toString() || entity.className,
         accessHash: (entity as any).accessHash?.toString() || null,
         title: (entity as any).title || (entity as any).username || 'Unknown Channel',
         className: entity.className
       };
    } catch(err: any) {
       throw new Error(`Channel not found or accessible: ${err.message}`);
    }
  },

  syncHistory: async (channelId: string) => {
    if (!permanentClient) throw new Error("Telegram client is not connected.");

    const config = telegramModel.getConfig();
    if (!config || !config.active_channels) throw new Error("No active channels configured.");
    
    let activeChannels: any[] = [];
    try { activeChannels = JSON.parse(config.active_channels); } catch { /* ignore parse error */ }
    
    const channelConfig = activeChannels.find(ch => ch.channelId?.toString() === channelId.toString());
    if (!channelConfig) throw new Error("Channel not in whitelist.");

    // Break away from the synchronous thread immediately (fire-and-forget sync)
    (async () => {
      try {
        console.log(`[Historical Sync] Starting deep sync for ${channelConfig.title || channelId}...`);
        activeSyncs.add(channelId.toString());
        
        // Ghost Record Cleanup: purge ledger entries whose files no longer exist on disk
        const completedJobs = ledgerModel.getCompletedJobsForChannel(channelId);
        let ghostsRemoved = 0;
        for (const job of completedJobs) {
          if (job.final_path) {
            const absolutePath = path.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
            if (!fs.existsSync(absolutePath)) {
              ledgerModel.deleteJob(job.id);
              ghostsRemoved++;
            }
          }
        }
        
        // Also purge any entries already marked MISSING (by getLedger's ghost detection)
        const missingJobs = ledgerModel.getMissingJobsForChannel(channelId);
        for (const job of missingJobs) {
          ledgerModel.deleteJob(job.id);
          ghostsRemoved++;
        }
        
        if (ghostsRemoved > 0) {
          console.log(`[Historical Sync] Purged ${ghostsRemoved} ghost/missing records.`);
        }

        let localCompletedCount = ledgerModel.getCompletedCountForChannel(channelId);
        const limit = channelConfig.limit || 0; // 0 = unlimited

        // Build InputPeer directly — bypasses GramJS's unreliable entity cache
        const parsedId = /^-?\d+$/.test(channelId) ? BigInt(channelId) : channelId;
        
        let inputPeer: any;
        if (channelConfig.accessHash) {
            const accessHash = BigInt(channelConfig.accessHash) as any;
            if (channelConfig.className === 'Channel' || channelConfig.className === 'PeerChannel') {
                inputPeer = new Api.InputPeerChannel({ channelId: parsedId as any, accessHash });
            } else if (channelConfig.className === 'User' || channelConfig.className === 'PeerUser') {
                inputPeer = new Api.InputPeerUser({ userId: parsedId as any, accessHash });
            } else if (channelConfig.className === 'Chat' || channelConfig.className === 'PeerChat') {
                inputPeer = new Api.InputPeerChat({ chatId: parsedId as any });
            }
        }
        
        if (!inputPeer) {
            // Last resort — try the high-level resolver
            try {
               const entity = await permanentClient.getEntity(parsedId as any);
               inputPeer = await permanentClient.getInputEntity(entity);
            } catch(_e) {
               throw new Error(`Cannot resolve peer for channel ${channelId}. Try removing and re-adding.`);
            }
        }

        // Direct MTProto pagination — completely bypasses iterMessages & its cache dependency
        let offsetId = 0;
        let hasMore = true;
        const BATCH_SIZE = 100;

        while (hasMore) {
          // Check if sync was aborted
          if (!activeSyncs.has(channelId.toString())) {
             console.log(`[Historical Sync] Abort signal received for ${channelConfig.title || channelId}. Stopping.`);
             break;
          }

          if (limit > 0 && localCompletedCount >= limit) {
             console.log(`[Historical Sync] Quota maxed out (${limit}) for ${channelConfig.title}. Halting early!`);
             break;
          }

          const history = await permanentClient.invoke(
            new Api.messages.GetHistory({
              peer: inputPeer,
              offsetId,
              offsetDate: 0,
              addOffset: 0,
              limit: BATCH_SIZE,
              maxId: 0,
              minId: 0,
              hash: BigInt(0) as any,
            })
          );

          const batch = (history as any).messages || [];
          if (batch.length === 0) { hasMore = false; break; }

          for (const message of batch) {
            if (limit > 0 && localCompletedCount >= limit) break;
            
            // Check for abort signal inside the batch loop for instant response
            if (!activeSyncs.has(channelId.toString())) break;

            if (message.media?.document && message.media.document.mimeType === "audio/flac") {
              const sourceReference = `tg_${message.id}`;
              if (ledgerModel.checkExistsByReference(sourceReference)) continue;
              
              let filename = 'telegram_audio.flac';
              for (const attr of (message.media.document.attributes || [])) {
                if (attr.className === 'DocumentAttributeFilename' && attr.fileName) { filename = attr.fileName; }
              }

              console.log(`[Historical Sync] Discovering historical FLAC: ${filename}...`);
              
              const jobId = process.hrtime.bigint().toString() + randomBytes(4).toString('hex');
              const tempPath = path.join(STAGING_DIR, `${jobId}.flac`);
              
              // 1. Early Registration
              ledgerModel.createPendingJob(jobId, 'TELEGRAM', sourceReference, filename, channelId, null, Number(message.media.document.size));
              ledgerModel.updateJobStatus(jobId, 'DOWNLOADING', null, null);

              const buffer = await permanentClient.downloadMedia(message, {
                progressCallback: (received, total) => {
                  if (total) {
                    const progress = Math.round((Number(received) / Number(total)) * 100);
                    activeProgress.set(jobId, progress);
                  }
                }
              });

              if (!buffer) {
                ledgerModel.updateJobStatus(jobId, 'FAILED', null, 'Failed to download media buffer');
                activeProgress.delete(jobId);
                continue;
              }

              const fileHash = crypto.createHash('sha256').update(buffer as Buffer).digest('hex');
              const existing = ledgerModel.checkExistsByHash(fileHash);
              
              let isGhostRecord = false;
              if (existing && existing.status !== 'FAILED') {
                  if (existing.status === 'COMPLETED' && existing.final_path) {
                      const absolutePath = path.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
                      if (!fs.existsSync(absolutePath)) {
                          ledgerModel.deleteJob(existing.id);
                          isGhostRecord = true;
                      }
                  }
                  if (!isGhostRecord) {
                    ledgerModel.deleteJob(jobId); // Cleanup early registration
                    activeProgress.delete(jobId);
                    continue;
                  }
              }

              fs.writeFileSync(tempPath, buffer as Buffer);
            
              // Update ledger to PENDING and fill in the hash
              db.prepare("UPDATE ledger SET status = 'PENDING', content_hash = ? WHERE id = ?").run(fileHash, jobId);

              activeProgress.delete(jobId);
              ingestionQueue.push({ jobId, filePath: tempPath, source: 'TELEGRAM' });
              localCompletedCount++;
            }
          }

          // Advance the pagination cursor to the oldest message in this batch
          offsetId = batch[batch.length - 1].id;
        }
        console.log(`[Historical Sync] Completed historically traversing ${channelConfig.title}.`);
      } catch (err) {
        console.error(`[Historical Sync] Engine crashed:`, err);
      } finally {
        activeSyncs.delete(channelId.toString());
      }
    })();
  },

  abortSync: (channelId: string) => {
    activeSyncs.delete(channelId.toString());
    return true;
  },

  isSyncing: (channelId: string) => {
    return activeSyncs.has(channelId.toString());
  },


  bootListener: async () => {
    const config = telegramModel.getConfig();
    if (config && config.session_string) {
      console.log('[Telegram Boot] Restoring existing MTProto Session...');
      const session = new StringSession(config.session_string);
      permanentClient = new TelegramClient(session, parseInt(config.api_id), config.api_hash, { connectionRetries: 5 });
      try {
        await permanentClient.connect();
        setupListener(permanentClient);
        console.log('[Telegram Boot] Background Listener actively monitoring whitelisted channels.');
      } catch (err) {
        console.error('[Telegram Boot] Failed to restore session.', err);
      }
    }
  },

  getActiveSyncCount: () => {
    return activeSyncs.size;
  },

  getDownloadProgress: () => {
    if (activeProgress.size === 0) return 0;
    
    let total = 0;
    activeProgress.forEach(p => total += p);
    return Math.round(total / activeProgress.size);
  }
};

export default telegramService;
