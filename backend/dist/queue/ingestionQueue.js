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
const fastq_1 = __importDefault(require("fastq"));
const sanitize_filename_1 = __importDefault(require("sanitize-filename"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const ledgerModel_1 = __importDefault(require("../models/ledgerModel"));
const settingsModel_1 = __importDefault(require("../models/settingsModel"));
// Configurable Queue Concurrency
const QUEUE_CONCURRENCY = 1;
// Base library directory mapping
const LIBRARY_DIR = path_1.default.resolve(__dirname, '../../../library');
if (!fs_1.default.existsSync(LIBRARY_DIR)) {
    fs_1.default.mkdirSync(LIBRARY_DIR, { recursive: true });
}
const worker = async (task) => {
    const { jobId, filePath, source } = task;
    try {
        // 1. Validate and Parse Metadata
        let metadata;
        try {
            const mm = await Promise.resolve().then(() => __importStar(require('music-metadata')));
            metadata = await mm.parseFile(filePath, { duration: true });
        }
        catch (parseError) {
            throw new Error(`File validation failed: ${parseError.message}`);
        }
        if (!metadata.format || !metadata.format.container) {
            throw new Error('Invalid audio file format');
        }
        const tags = metadata.common;
        const settings = settingsModel_1.default.getAllSettings();
        const missingTagAction = settings['missing_tag_action'] || 'manual';
        const outputTemplate = settings['output_template'] || '/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac';
        // Extract tags
        let artist = tags.artist || tags.albumartist;
        let album = tags.album;
        let title = tags.title;
        let trackNo = tags.track.no ? String(tags.track.no).padStart(2, '0') : undefined;
        // 2. Handle Missing Tags
        if (!artist || !album || !title) {
            if (missingTagAction === 'manual') {
                // Halt and mark as ACTION_NEEDED
                ledgerModel_1.default.updateJobStatus(jobId, 'ACTION_NEEDED', null, 'Missing audio metadata (Artist, Album, or Title). Manual action required.');
                return; // Retain file in staging
            }
            else if (missingTagAction === 'quarantine') {
                artist = artist || 'Unknown Artist';
                album = album || 'Unknown Album';
                title = title || `Unknown Title - ${jobId.substring(0, 8)}`;
                trackNo = trackNo || '00';
            }
            else {
                throw new Error('Missing audio metadata and unhandled missing_tag_action.');
            }
        }
        // 3. Sanitize
        const safeArtist = (0, sanitize_filename_1.default)(artist || 'Unknown Artist');
        const safeAlbum = (0, sanitize_filename_1.default)(album || 'Unknown Album');
        const safeTitle = (0, sanitize_filename_1.default)(title || 'Unknown Title');
        const safeTrack = (0, sanitize_filename_1.default)(trackNo || '00');
        // 4. Resolve Template
        // E.g., /library/{{artist}}/{{album}}/{{track}} - {{title}}.flac
        let finalRelativePath = outputTemplate
            .replace('{{artist}}', safeArtist)
            .replace('{{album}}', safeAlbum)
            .replace('{{title}}', safeTitle)
            .replace('{{track}}', safeTrack);
        // Strip leading "/library/" if present since we append to LIBRARY_DIR
        if (finalRelativePath.startsWith('/library/')) {
            finalRelativePath = finalRelativePath.substring('/library/'.length);
        }
        // Also remove leading slash if it exists
        if (finalRelativePath.startsWith('/')) {
            finalRelativePath = finalRelativePath.substring(1);
        }
        // Ensure extension is .flac correctly
        if (!finalRelativePath.toLowerCase().endsWith('.flac')) {
            finalRelativePath += '.flac';
        }
        const finalAbsolutePath = path_1.default.join(LIBRARY_DIR, finalRelativePath);
        // 5. Build directory and Move
        const targetDir = path_1.default.dirname(finalAbsolutePath);
        await fs_1.default.promises.mkdir(targetDir, { recursive: true });
        // In node, cross-device copy/rename can fail if staging and library are on different drives in docker,
        // so we copy and unlink to be absolutely safe
        await fs_1.default.promises.copyFile(filePath, finalAbsolutePath);
        await fs_1.default.promises.unlink(filePath);
        // 6. Complete Job
        ledgerModel_1.default.updateJobStatus(jobId, 'COMPLETED', `/library/${finalRelativePath.replace(/\\/g, '/')}`, null);
    }
    catch (err) {
        console.error(`Ingestion Queue Error (Job ${jobId}):`, err);
        // Move to failed status
        ledgerModel_1.default.updateJobStatus(jobId, 'FAILED', null, err.message || 'Unknown error');
    }
};
const ingestionQueue = fastq_1.default.promise(worker, QUEUE_CONCURRENCY);
exports.default = ingestionQueue;
