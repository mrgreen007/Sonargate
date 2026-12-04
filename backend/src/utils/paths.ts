import path from 'path';
import fs from 'fs';
import sanitize from 'sanitize-filename';

export const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../../data');
export const STAGING_DIR = process.env.STAGING_DIR || path.resolve(__dirname, '../../../staging');
export const LIBRARY_DIR = process.env.LIBRARY_DIR || path.resolve(__dirname, '../../../library');

export const ensureAppDirectories = () => {
  for (const dir of [DATA_DIR, STAGING_DIR, LIBRARY_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
};

/**
 * Hardcoded canonical library layout: {Artist}/{Album}/{Track} - {Title}.flac
 */
export const buildLibraryRelativePath = (
  artist?: string | null,
  album?: string | null,
  track?: string | number | null,
  title?: string | null
): string => {
  const safeArtist = sanitize((artist || '').trim()) || 'Unknown Artist';
  const safeAlbum = sanitize((album || '').trim()) || 'Unknown Album';
  const safeTitle = sanitize((title || '').trim()) || 'Unknown Title';

  let trackStr = '00';
  if (track !== undefined && track !== null && String(track).trim() !== '') {
    const parsed = parseInt(String(track), 10);
    if (!isNaN(parsed) && parsed >= 0) {
      trackStr = String(parsed).padStart(2, '0');
    } else {
      trackStr = sanitize(String(track).trim()) || '00';
    }
  }

  return `${safeArtist}/${safeAlbum}/${trackStr} - ${safeTitle}.flac`;
};

export const toLibraryDbPath = (absolutePath: string): string => {
  const rel = path.relative(LIBRARY_DIR, absolutePath).replace(/\\/g, '/');
  return `/library/${rel}`;
};

export const fromLibraryDbPath = (dbPath: string): string => {
  const rel = dbPath.replace(/^\/?library\//i, '');
  return path.join(LIBRARY_DIR, rel);
};

export const pruneEmptyParentDirs = (filePath: string, stopDir: string = LIBRARY_DIR) => {
  try {
    const resolvedStop = path.resolve(stopDir);
    let dir = path.dirname(path.resolve(filePath));
    while (dir !== resolvedStop && dir.startsWith(resolvedStop + path.sep)) {
      if (!fs.existsSync(dir)) {
        dir = path.dirname(dir);
        continue;
      }
      const contents = fs.readdirSync(dir);
      if (contents.length === 0) {
        fs.rmdirSync(dir);
        dir = path.dirname(dir);
      } else {
        break;
      }
    }
  } catch {
    // Ignore cleanup errors
  }
};
