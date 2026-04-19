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
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const ledgerModel_1 = __importDefault(require("../models/ledgerModel"));
const ingestionQueue_1 = __importDefault(require("../queue/ingestionQueue"));
// Resolve host-mapped staging directory
const STAGING_DIR = path_1.default.resolve(__dirname, '../../../staging');
if (!fs_1.default.existsSync(STAGING_DIR)) {
    fs_1.default.mkdirSync(STAGING_DIR, { recursive: true });
}
// Map the core library path for ghost-record dedup checking
const LIBRARY_DIR = path_1.default.resolve(__dirname, '../../../library');
// Memory storage to hash the file before writing to disk (preventing double writes if duplicate)
// Wait, if it's large files, memory storage is bad. Let's use diskStorage and hash after, or stream it.
const storage = multer_1.default.diskStorage({
    destination: (req, file, cb) => {
        cb(null, STAGING_DIR);
    },
    filename: (req, file, cb) => {
        // Generate temporary UUID for staging naming
        const tempId = crypto_1.default.randomUUID();
        cb(null, tempId + path_1.default.extname(file.originalname));
    }
});
const upload = (0, multer_1.default)({
    storage,
    limits: { fileSize: 500 * 1024 * 1024 } // 500MB limit for local high-res FLAC batches
});
const ingestionController = {
    // Expose the multer middleware
    uploadMiddleware: upload.single('file'),
    handleLocalUpload: async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'No file uploaded' });
            }
            const filePath = req.file.path;
            const originalName = req.file.originalname;
            // 1. Calculate File Hash for Deduplication (SHA-256) using a Stream to save RAM
            const fileHash = await new Promise((resolve, reject) => {
                const hashSum = crypto_1.default.createHash('sha256');
                const stream = fs_1.default.createReadStream(filePath);
                stream.on('data', chunk => hashSum.update(chunk));
                stream.on('end', () => resolve(hashSum.digest('hex')));
                stream.on('error', reject);
            });
            // 2. Check Ledger for Duplicates
            const existing = ledgerModel_1.default.checkExistsByReference(fileHash);
            let isGhostRecord = false;
            if (existing && existing.status !== 'FAILED') {
                if (existing.status === 'COMPLETED' && existing.final_path) {
                    // Verify physical existence of the file
                    const absolutePath = path_1.default.join(LIBRARY_DIR, existing.final_path.replace('/library/', ''));
                    if (!fs_1.default.existsSync(absolutePath)) {
                        console.log(`[Ghost Record Detected] File ${existing.final_path} missing from disk. Evicting dead record to permit clean upload.`);
                        ledgerModel_1.default.deleteJob(existing.id);
                        isGhostRecord = true;
                    }
                }
                if (!isGhostRecord) {
                    if (fs_1.default.existsSync(filePath))
                        fs_1.default.unlinkSync(filePath);
                    return res.status(409).json({ error: `Duplicate file detected. Media is currently in ${existing.status} status.` });
                }
            }
            // 3. Register PENDING task in Ledger
            // We use the fileHash as the source_reference for local files
            const jobId = path_1.default.parse(req.file.filename).name; // Using multer's tempId
            ledgerModel_1.default.createPendingJob(jobId, 'LOCAL', fileHash, originalName);
            // 4. Push job to Worker Queue
            ingestionQueue_1.default.push({ jobId, filePath, source: 'LOCAL' }).catch(err => {
                console.error(`Queue Push Error for Job ${jobId}:`, err);
            });
            return res.status(202).json({
                message: 'File uploaded to staging successfully and queued for processing.',
                jobId,
                hash: fileHash
            });
        }
        catch (err) {
            console.error('Ingestion Error:', err);
            // Cleanup if failed
            if (req.file && req.file.path && fs_1.default.existsSync(req.file.path)) {
                fs_1.default.unlinkSync(req.file.path);
            }
            return res.status(500).json({ error: 'Ingestion processing failed' });
        }
    },
    getTags: async (req, res) => {
        try {
            const { id } = req.params;
            const filePath = path_1.default.join(STAGING_DIR, `${id}.flac`);
            if (!fs_1.default.existsSync(filePath)) {
                return res.status(404).json({ error: 'File not found in staging.' });
            }
            // Use music-metadata to dynamically read the tags easily
            const mm = await Promise.resolve().then(() => __importStar(require('music-metadata')));
            const metadata = await mm.parseFile(filePath);
            return res.json({
                artist: metadata.common.artist || metadata.common.albumartist || '',
                album: metadata.common.album || '',
                title: metadata.common.title || '',
                track: metadata.common.track?.no ? String(metadata.common.track.no) : '',
                year: metadata.common.year ? String(metadata.common.year) : '',
                genre: metadata.common.genre?.length ? metadata.common.genre[0] : ''
            });
        }
        catch (err) {
            return res.status(500).json({ error: 'Failed to read tags' });
        }
    },
    updateTags: async (req, res) => {
        try {
            const { id } = req.params;
            const { artist, album, title, track, year, genre } = req.body;
            const filePath = path_1.default.join(STAGING_DIR, `${id}.flac`);
            if (!fs_1.default.existsSync(filePath)) {
                return res.status(404).json({ error: 'File not found in staging.' });
            }
            // We must dynamically import metaflac-js since it's a commonjs module usually
            const Metaflac = (await Promise.resolve().then(() => __importStar(require('metaflac-js')))).default || require('metaflac-js');
            const flac = new Metaflac(filePath);
            // Update Tags
            if (artist)
                flac.setTag(`ARTIST=${artist}`);
            if (album)
                flac.setTag(`ALBUM=${album}`);
            if (title)
                flac.setTag(`TITLE=${title}`);
            if (track)
                flac.setTag(`TRACKNUMBER=${track}`);
            if (year)
                flac.setTag(`DATE=${year}`);
            if (genre)
                flac.setTag(`GENRE=${genre}`);
            flac.save();
            // Reset ledger back to PENDING and requeue!
            ledgerModel_1.default.updateJobStatus(id, 'PENDING', null, null);
            ingestionQueue_1.default.push({ jobId: id, filePath, source: 'LOCAL' }).catch(err => {
                console.error(`Queue Push Error for Job ${id}:`, err);
            });
            return res.json({ message: 'Tags updated successfully and file re-queued.' });
        }
        catch (err) {
            console.error(err);
            return res.status(500).json({ error: 'Failed to update tags: ' + err.message });
        }
    },
    getLedger: (req, res) => {
        try {
            const jobs = ledgerModel_1.default.getRecentJobs(50);
            // Verify COMPLETED entries still have files on disk
            for (const job of jobs) {
                if (job.status === 'COMPLETED' && job.final_path) {
                    const absolutePath = path_1.default.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
                    if (!fs_1.default.existsSync(absolutePath)) {
                        ledgerModel_1.default.updateJobStatus(job.id, 'MISSING', job.final_path, 'File deleted from library');
                        job.status = 'MISSING';
                        job.error_reason = 'File deleted from library';
                    }
                }
            }
            res.json(jobs);
        }
        catch (err) {
            res.status(500).json({ error: 'Failed to fetch ledger' });
        }
    },
    deleteLedgerEntry: (req, res) => {
        try {
            const { id } = req.params;
            // Look up the entry first to find associated files
            const job = ledgerModel_1.default.getRecentJobs(1000).find((j) => j.id === id);
            if (!job) {
                return res.status(404).json({ error: 'Ledger entry not found.' });
            }
            let filesDeleted = [];
            // Delete library file if it exists
            if (job.final_path) {
                const libPath = path_1.default.join(LIBRARY_DIR, job.final_path.replace('/library/', ''));
                if (fs_1.default.existsSync(libPath)) {
                    fs_1.default.unlinkSync(libPath);
                    filesDeleted.push('library');
                    // Clean up empty parent directories
                    try {
                        let dir = path_1.default.dirname(libPath);
                        while (dir !== LIBRARY_DIR) {
                            const contents = fs_1.default.readdirSync(dir);
                            if (contents.length === 0) {
                                fs_1.default.rmdirSync(dir);
                                dir = path_1.default.dirname(dir);
                            }
                            else {
                                break;
                            }
                        }
                    }
                    catch (e) { }
                }
            }
            // Delete staging file if it exists
            const stagingPath = path_1.default.join(STAGING_DIR, `${id}.flac`);
            if (fs_1.default.existsSync(stagingPath)) {
                fs_1.default.unlinkSync(stagingPath);
                filesDeleted.push('staging');
            }
            // Delete the ledger entry
            ledgerModel_1.default.deleteJob(id);
            res.json({
                message: `Entry deleted.${filesDeleted.length > 0 ? ` Removed files from: ${filesDeleted.join(', ')}` : ''}`
            });
        }
        catch (err) {
            res.status(500).json({ error: 'Failed to delete entry: ' + err.message });
        }
    }
};
exports.default = ingestionController;
