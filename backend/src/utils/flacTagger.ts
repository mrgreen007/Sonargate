import crypto from 'crypto';
import fs from 'fs';
import * as mm from 'music-metadata';

export interface ParsedFlacMetadata {
  artist: string | null;
  album: string | null;
  title: string | null;
  track: string | null;
  year: string | null;
  genre: string | null;
  isrc: string | null;
  duration: number | null;
  sampleRate: number | null;
  bitsPerSample: number | null;
  bitrate: number | null;
  audioMd5: string | null;
  hasPicture: boolean;
  codec: string | null;
  container: string | null;
}

/**
 * Validates and normalizes an ISRC against ISO 3901 (2-letter country + 3-char registrant + 7 digits).
 * Rejects website spam / watermarks sometimes stuffed into Vorbis ISRC tags.
 */
export const normalizeValidIsrc = (raw?: string | null): string | null => {
  if (!raw) return null;
  const cleaned = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
};

/**
 * Reads the 16-byte uncompressed PCM MD5 directly from the FLAC STREAMINFO header (bytes 26..42).
 * music-metadata does not always populate format.audioMD5, so reading STREAMINFO directly is fast and reliable.
 */
export const readFlacStreamInfoMd5 = (filePath: string): string | null => {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(42);
    const bytesRead = fs.readSync(fd, buf, 0, 42, 0);
    if (bytesRead < 42) return null;
    if (buf.subarray(0, 4).toString('ascii') !== 'fLaC') return null;

    const blockType = buf.readUInt8(4) & 0x7f;
    if (blockType !== 0) return null; // First metadata block must be STREAMINFO (0)

    const hex = buf.subarray(26, 42).toString('hex');
    if (!hex || /^0+$/.test(hex)) return null;
    return hex;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
};

export const computeFileSha256 = (filePath: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    const hashSum = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hashSum.update(chunk));
    stream.on('end', () => resolve(hashSum.digest('hex')));
    stream.on('error', reject);
  });
};

export const extractFlacMetadata = async (filePath: string): Promise<ParsedFlacMetadata> => {
  const metadata = await mm.parseFile(filePath, { duration: true });
  const common = metadata.common;
  const format = metadata.format;

  let audioMd5: string | null = readFlacStreamInfoMd5(filePath);
  if (!audioMd5 && format.audioMD5) {
    const hex = Buffer.from(format.audioMD5).toString('hex');
    if (hex && !/^0+$/.test(hex)) {
      audioMd5 = hex;
    }
  }

  let validIsrc: string | null = null;
  if (common.isrc && common.isrc.length > 0) {
    for (const candidate of common.isrc) {
      validIsrc = normalizeValidIsrc(candidate);
      if (validIsrc) break;
    }
  }

  return {
    artist: (common.artist || common.albumartist || '').trim() || null,
    album: (common.album || '').trim() || null,
    title: (common.title || '').trim() || null,
    track: common.track?.no ? String(common.track.no).padStart(2, '0') : null,
    year: common.year ? String(common.year) : null,
    genre: common.genre?.length ? common.genre[0] : null,
    isrc: validIsrc,
    duration: typeof format.duration === 'number' && !isNaN(format.duration) ? format.duration : null,
    sampleRate: typeof format.sampleRate === 'number' && !isNaN(format.sampleRate) ? format.sampleRate : null,
    bitsPerSample: typeof format.bitsPerSample === 'number' && !isNaN(format.bitsPerSample) ? format.bitsPerSample : null,
    bitrate: typeof format.bitrate === 'number' && !isNaN(format.bitrate) ? format.bitrate : null,
    audioMd5,
    hasPicture: Boolean(common.picture && common.picture.length > 0),
    codec: format.codec || null,
    container: format.container || null,
  };
};

export interface FlacTagPatch {
  artist?: string | null;
  album?: string | null;
  title?: string | null;
  track?: string | null;
  year?: string | null;
  genre?: string | null;
  isrc?: string | null;
}

export const writeFlacTags = async (
  filePath: string,
  tags: FlacTagPatch,
  coverBuffer?: Buffer | null
): Promise<void> => {
  const Metaflac = (await import('metaflac-js')).default;
  const flac = new Metaflac(filePath);

  // Guard against FLAC files without a PADDING block (metaflac-js expects a Buffer on save)
  if (!flac.padding) {
    flac.padding = Buffer.alloc(1024);
  }

  const applyField = (vorbisKey: string, value?: string | null) => {
    if (value && value.trim()) {
      const upperKey = vorbisKey.toUpperCase();
      (flac as any).tags = flac.getAllTags().filter((t: string) => t.split('=')[0].toUpperCase() !== upperKey);
      flac.setTag(`${upperKey}=${value.trim()}`);
    }
  };

  applyField('ARTIST', tags.artist);
  applyField('ALBUM', tags.album);
  applyField('TITLE', tags.title);
  applyField('TRACKNUMBER', tags.track);
  applyField('DATE', tags.year);
  applyField('GENRE', tags.genre);
  applyField('ISRC', normalizeValidIsrc(tags.isrc));

  if (coverBuffer && coverBuffer.length > 0 && flac.getPicturesSpecs().length === 0) {
    try {
      flac.importPictureFromBuffer(coverBuffer);
    } catch (err: any) {
      console.warn(`[FlacTagger] Skipping cover embed for ${filePath}: ${err.message}`);
    }
  }

  flac.save();
};
