import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions";
import { NewMessage } from "telegram/events";
import telegramModel from "../models/telegramModel";
import ledgerModel from "../models/ledgerModel";
import ingestionQueue from "../queue/ingestionQueue";
import dedupService, { isGhostRecord } from "./dedupService";
import libraryScannerService from "./libraryScannerService";
import { computeFileSha256, extractFlacMetadata } from "../utils/flacTagger";
import { LIBRARY_DIR, STAGING_DIR, ensureAppDirectories } from "../utils/paths";
import * as path from "path";
import * as fs from "fs";
import { randomBytes } from "crypto";

ensureAppDirectories();

// Auth Memory Store
const pendingClients = new Map<string, TelegramClient>();
let permanentClient: TelegramClient | null = null;
const activeSyncs = new Set<string>();
const activeProgress = new Map<string, number>();

interface TelegramAudioHints {
  filename: string;
  fileSize: number;
  performer: string | null;
  title: string | null;
  duration: number | null;
}

const extractTelegramAudioHints = (doc: any): TelegramAudioHints => {
  let filename = 'telegram_audio.flac';
  let performer: string | null = null;
  let title: string | null = null;
  let duration: number | null = null;

  for (const attr of doc.attributes || []) {
    if (attr.className === 'DocumentAttributeFilename' && attr.fileName) {
      filename = attr.fileName;
    } else if (attr.className === 'DocumentAttributeAudio') {
      if (attr.performer) performer = String(attr.performer).trim();
      if (attr.title) title = String(attr.title).trim();
      if (attr.duration) duration = Number(attr.duration);
    }
  }

  return {
    filename,
    fileSize: Number(doc.size || 0),
    performer,
    title,
    duration
  };
};

export const shouldSkipPreDownload = (sourceReference: string, hints: TelegramAudioHints): boolean => {
  const existingByRef = ledgerModel.checkExistsByReference(sourceReference);
  if (existingByRef) {
    if (existingByRef.status === 'MISSING') {
      ledgerModel.deleteJob(existingByRef.id);
    } else if (!isGhostRecord(existingByRef)) {
      return true;
    }
  }

  if (ledgerModel.isSupersededTelegramRefActive(sourceReference)) {
    console.log(`[Telegram] Pre-download skip (superseded duplicate message): ${hints.filename}`);
    return true;
  }

  const preMatch = ledgerModel.findTelegramPreDownloadMatch({
    fileSize: hints.fileSize,
    fileName: hints.filename,
    performer: hints.performer,
    title: hints.title,
    duration: hints.duration
  });

  if (preMatch && !isGhostRecord(preMatch)) {
    const isExactSameSizeAndName =
      preMatch.file_size &&
      hints.fileSize &&
      Number(preMatch.file_size) === hints.fileSize &&
      preMatch.original_filename?.toLowerCase() === hints.filename.toLowerCase();

    if (isExactSameSizeAndName) {
      console.log(`[Telegram] Pre-download skip (exact size & filename match): ${hints.filename}`);
      return true;
    }

    // If existing is < 24-bit and incoming Telegram file is >40% larger, allow download to check for Hi-Res upgrade
    const existingIsSubHiRes = !preMatch.bits_per_sample || Number(preMatch.bits_per_sample) < 24;
    const incomingLooksSignificantlyLarger =
      preMatch.file_size && hints.fileSize && hints.fileSize > Number(preMatch.file_size) * 1.4;

    if (existingIsSubHiRes && incomingLooksSignificantlyLarger) {
      console.log(`[Telegram] Potential Hi-Res upgrade detected for ${hints.filename}; allowing download.`);
      return false;
    }

    console.log(`[Telegram] Pre-download skip (track already in library): ${hints.filename}`);
    return true;
  }

  return false;
};

export const ingestTelegramFlacMessage = async (params: {
  client: TelegramClient;
  message: any;
  channelId: string;
  sourceReference: string;
  hints: TelegramAudioHints;
  logPrefix: string;
}): Promise<boolean> => {
  const { client, message, channelId, sourceReference, hints, logPrefix } = params;

  if (shouldSkipPreDownload(sourceReference, hints)) {
    return false;
  }

  console.log(`${logPrefix} Discovering FLAC: ${hints.filename}...`);

  const jobId = process.hrtime.bigint().toString() + randomBytes(4).toString('hex');
  const tempPath = path.join(STAGING_DIR, `${jobId}.flac`);

  ledgerModel.createPendingJob(jobId, 'TELEGRAM', sourceReference, hints.filename, channelId, null, hints.fileSize);
  ledgerModel.updateJobStatus(jobId, 'DOWNLOADING', null, null);

  try {
    await client.downloadMedia(message, {
      outputFile: tempPath,
      progressCallback: (received, total) => {
        if (total) {
          const progress = Math.round((Number(received) / Number(total)) * 100);
          activeProgress.set(jobId, progress);
        }
      }
    });

    const fileHash = await computeFileSha256(tempPath);
    let audioMd5: string | null = null;
    try {
      const parsed = await extractFlacMetadata(tempPath);
      audioMd5 = parsed.audioMd5;
    } catch {
      // Worker handles validation failure cleanly
    }

    const exactMatch = dedupService.checkExactBinaryDuplicate(fileHash, audioMd5, jobId);
    if (exactMatch) {
      const dupReason = exactMatch.content_hash === fileHash
        ? 'Duplicate file: identical SHA-256 content already exists.'
        : 'Duplicate track: identical lossless audio stream (audioMD5) already exists.';
      console.log(`${logPrefix} Blocked duplicate file (${exactMatch.status}) for ${hints.filename}.`);
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      ledgerModel.updateJobStatus(jobId, 'FAILED', null, dupReason);
      activeProgress.delete(jobId);
      return false;
    }

    ledgerModel.updateJobWithHash(jobId, fileHash, 'PENDING');
    activeProgress.delete(jobId);
    ingestionQueue.push({ jobId, filePath: tempPath, source: 'TELEGRAM' }).catch((err) => {
      console.error(`Queue Push Error for Job ${jobId}:`, err);
    });
    return true;
  } catch (err) {
    console.error(`${logPrefix} Failed to download ${hints.filename}:`, err);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    ledgerModel.updateJobStatus(jobId, 'FAILED', null, `Download failed: ${err}`);
    activeProgress.delete(jobId);
    return false;
  }
};

const setupListener = (client: TelegramClient) => {
  client.addEventHandler(async (event: any) => {
    const message = event.message;
    if (!message || !message.peerId) return;

    const config = telegramModel.getConfig();
    if (!config || !config.active_channels) return;

    let activeChannels: any[];
    try {
      activeChannels = JSON.parse(config.active_channels);
    } catch {
      return;
    }

    const chat = await message.getChat();
    const incomingChatId = chat?.id?.toString();

    const channelConfig = activeChannels.find((ch) => ch.channelId?.toString() === incomingChatId);
    if (!channelConfig || !incomingChatId) return;

    // Evaluate Quotas
    if (channelConfig.limit && channelConfig.limit > 0) {
      const completedCount = ledgerModel.getCompletedCountForChannel(incomingChatId);
      if (completedCount >= channelConfig.limit) {
        console.log(`[Telegram Listener] Quota limit reached (${completedCount}/${channelConfig.limit}) for channel ${channelConfig.title || incomingChatId}. Skipping.`);
        return;
      }
    }

    if (message.document && message.document.mimeType === "audio/flac") {
      const sourceReference = `tg_${incomingChatId}_${message.id}`;
      const hints = extractTelegramAudioHints(message.document);
      await ingestTelegramFlacMessage({
        client,
        message,
        channelId: incomingChatId,
        sourceReference,
        hints,
        logPrefix: '[Telegram Listener]'
      });
    }
  }, new NewMessage({}));
};

const telegramService = {
  sendCode: async (phone: string, apiId: number, apiHash: string) => {
    const session = new StringSession("");
    const client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 5 });
    await client.connect();

    const result = await client.sendCode({ apiId, apiHash }, phone);
    pendingClients.set(phone, client);
    return result.phoneCodeHash;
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
    pendingClients.delete(phone);

    const currentConfig = telegramModel.getConfig();
    if (currentConfig) {
      telegramModel.updateSession(currentConfig.id, sessionString);
    } else {
      telegramModel.saveConfig(apiId.toString(), apiHash, sessionString);
    }

    permanentClient = client;
    setupListener(client);

    return { sessionString };
  },

  validateChannel: async (identifier: string) => {
    if (!permanentClient) throw new Error("Telegram client is not connected.");

    try {
      const entity = await permanentClient.getEntity(identifier);
      return {
        channelId: entity.id?.toString() || entity.className,
        accessHash: (entity as any).accessHash?.toString() || null,
        title: (entity as any).title || (entity as any).username || 'Unknown Channel',
        className: entity.className
      };
    } catch (err: any) {
      throw new Error(`Channel not found or accessible: ${err.message}`);
    }
  },

  syncHistory: async (channelId: string) => {
    if (!permanentClient) throw new Error("Telegram client is not connected.");

    const config = telegramModel.getConfig();
    if (!config || !config.active_channels) throw new Error("No active channels configured.");

    let activeChannels: any[] = [];
    try {
      activeChannels = JSON.parse(config.active_channels);
    } catch {
      /* ignore parse error */
    }

    const channelConfig = activeChannels.find((ch) => ch.channelId?.toString() === channelId.toString());
    if (!channelConfig) throw new Error("Channel not in whitelist.");

    (async () => {
      try {
        console.log(`[Historical Sync] Starting deep sync for ${channelConfig.title || channelId}...`);
        activeSyncs.add(channelId.toString());

        // Wait for any initial library back-feed scan so existing files are indexed before traversing channel history
        await libraryScannerService.waitUntilIdle();
        if (!activeSyncs.has(channelId.toString())) {
          return;
        }

        ledgerModel.cleanupGhostRecords(LIBRARY_DIR);

        let localCompletedCount = ledgerModel.getCompletedCountForChannel(channelId);
        const limit = channelConfig.limit || 0;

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

        if (!inputPeer && permanentClient) {
          try {
            const entity = await permanentClient.getEntity(parsedId as any);
            inputPeer = await permanentClient.getInputEntity(entity);
          } catch (_e) {
            throw new Error(`Cannot resolve peer for channel ${channelId}. Try removing and re-adding.`);
          }
        }

        let offsetId = 0;
        let hasMore = true;
        const BATCH_SIZE = 100;

        while (hasMore && permanentClient) {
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
              hash: BigInt(0) as any
            })
          );

          const batch = (history as any).messages || [];
          if (batch.length === 0) {
            hasMore = false;
            break;
          }

          for (const message of batch) {
            if (limit > 0 && localCompletedCount >= limit) break;
            if (!activeSyncs.has(channelId.toString())) break;

            if (message.media?.document && message.media.document.mimeType === "audio/flac") {
              const sourceReference = `tg_${channelId}_${message.id}`;
              const hints = extractTelegramAudioHints(message.media.document);

              const ingested = await ingestTelegramFlacMessage({
                client: permanentClient,
                message,
                channelId,
                sourceReference,
                hints,
                logPrefix: '[Historical Sync]'
              });

              if (ingested) {
                localCompletedCount++;
              }
            }
          }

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
    activeProgress.forEach((p) => (total += p));
    return Math.round(total / activeProgress.size);
  }
};

export default telegramService;
