import fs from 'fs';
import path from 'path';
import { LIBRARY_DIR } from '../utils/paths';

export const MANIFEST_DIR = path.join(LIBRARY_DIR, '.sonargate');
export const MANIFEST_PATH = path.join(MANIFEST_DIR, 'manifest.jsonl');

export interface ManifestEntry {
  id?: string;
  source_type: string;
  source_reference: string;
  source_channel?: string | null;
  content_hash?: string | null;
  audio_md5?: string | null;
  isrc?: string | null;
  final_path: string;
  file_size?: number | null;
  sample_rate?: number | null;
  bits_per_sample?: number | null;
  created_at?: string | null;
  updated_at?: string;
}

export interface ManifestIndex {
  byFinalPath: Map<string, ManifestEntry>;
  byHash: Map<string, ManifestEntry>;
}

const manifestService = {
  loadIndex: (): ManifestIndex => {
    const byFinalPath = new Map<string, ManifestEntry>();
    const byHash = new Map<string, ManifestEntry>();

    try {
      if (!fs.existsSync(MANIFEST_PATH)) {
        return { byFinalPath, byHash };
      }

      const raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
      const lines = raw.split(/\r?\n/);

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as ManifestEntry;
          if (!parsed || !parsed.final_path || !parsed.source_type || !parsed.source_reference) {
            continue;
          }
          byFinalPath.set(parsed.final_path, parsed);
          if (parsed.content_hash) {
            byHash.set(parsed.content_hash, parsed);
          }
        } catch {
          // Ignore malformed lines — manifest is strictly advisory
        }
      }
    } catch (err: any) {
      console.warn(`[Manifest] Failed to read optional manifest (non-fatal): ${err.message}`);
    }

    return { byFinalPath, byHash };
  },

  recordEntry: (entry: ManifestEntry): void => {
    try {
      if (!entry.final_path) return;
      if (!fs.existsSync(MANIFEST_DIR)) {
        fs.mkdirSync(MANIFEST_DIR, { recursive: true });
      }
      const payload: ManifestEntry = {
        ...entry,
        updated_at: new Date().toISOString()
      };
      fs.appendFileSync(MANIFEST_PATH, JSON.stringify(payload) + '\n', 'utf8');
    } catch (err: any) {
      console.warn(`[Manifest] Failed to append manifest entry (non-fatal): ${err.message}`);
    }
  },

  compactFromLedgerRows: (rows: any[]): void => {
    try {
      if (!fs.existsSync(MANIFEST_DIR)) {
        fs.mkdirSync(MANIFEST_DIR, { recursive: true });
      }
      const tempPath = path.join(MANIFEST_DIR, `manifest.${process.pid}.tmp`);
      const lines: string[] = [];

      for (const row of rows) {
        if (!row.final_path || row.status !== 'COMPLETED') continue;
        const entry: ManifestEntry = {
          id: row.id,
          source_type: row.source_type,
          source_reference: row.source_reference,
          source_channel: row.source_channel ?? null,
          content_hash: row.content_hash ?? null,
          audio_md5: row.audio_md5 ?? null,
          isrc: row.isrc ?? null,
          final_path: row.final_path,
          file_size: row.file_size ?? null,
          sample_rate: row.sample_rate ?? null,
          bits_per_sample: row.bits_per_sample ?? null,
          created_at: row.created_at ?? null,
          updated_at: new Date().toISOString()
        };
        lines.push(JSON.stringify(entry));
      }

      fs.writeFileSync(tempPath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
      fs.renameSync(tempPath, MANIFEST_PATH);
    } catch (err: any) {
      console.warn(`[Manifest] Failed to compact manifest (non-fatal): ${err.message}`);
    }
  }
};

export default manifestService;
