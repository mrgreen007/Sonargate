import path from 'path';
import { execFile } from 'child_process';
import settingsModel from '../models/settingsModel';
import { ParsedFlacMetadata } from '../utils/flacTagger';
import { LIBRARY_DIR } from '../utils/paths';

const USER_AGENT = 'Sonargate/1.0 (https://github.com/mrgreen007/sonargate)';
const MB_BASE = 'https://musicbrainz.org/ws/2';
const CAA_BASE = 'https://coverartarchive.org';
const ACOUSTID_BASE = 'https://api.acoustid.org/v2/lookup';

// MusicBrainz strict rate limit: max 1 request/sec
let lastMbRequestAt = 0;
let mbQueue: Promise<void> = Promise.resolve();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const scheduleMbFetch = async (url: string): Promise<any | null> => {
  const run = async () => {
    const now = Date.now();
    const waitMs = Math.max(0, 1100 - (now - lastMbRequestAt));
    if (waitMs > 0) await sleep(waitMs);
    lastMbRequestAt = Date.now();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json'
        },
        signal: controller.signal
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  const resultPromise = mbQueue.then(run, run);
  mbQueue = resultPromise.then(() => undefined, () => undefined);
  return resultPromise;
};

const normalizeStr = (s?: string | null): string =>
  (s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const isGenericPlaceholder = (val?: string | null): boolean => {
  const n = (val || '').trim().toLowerCase();
  return (
    !n ||
    n === 'unknown artist' ||
    n === 'unknown album' ||
    n === 'unknown title' ||
    n === 'unknown' ||
    n === 'unsorted' ||
    n === 'misc' ||
    n === 'downloads'
  );
};

export interface StructuralHints {
  artist?: string;
  album?: string;
  title?: string;
  track?: string;
}

/**
 * Extracts safe metadata clues from an original filename or canonical /library/{Artist}/{Album}/{Track} - {Title}.flac path.
 */
export const extractStructuralHints = (filePath: string, originalFilename?: string | null): StructuralHints => {
  const hints: StructuralHints = {};

  // 1. Check parent folders only when file resides at exact canonical depth 2 under LIBRARY_DIR ({Artist}/{Album}/{File})
  const resolvedLib = path.resolve(LIBRARY_DIR);
  const resolvedFile = path.resolve(filePath);
  if (resolvedFile.startsWith(resolvedLib + path.sep)) {
    const relSegments = path.relative(resolvedLib, resolvedFile).split(path.sep);
    if (relSegments.length === 3) {
      const [artistDir, albumDir] = relSegments;
      if (!isGenericPlaceholder(artistDir) && !isGenericPlaceholder(albumDir)) {
        hints.artist = artistDir;
        hints.album = albumDir;
      }
    }
  }

  const baseName = path.parse(originalFilename || path.basename(filePath)).name.trim();
  if (!baseName) return hints;

  // Match "01 - Title" or "01. Title" (never mistake a leading track number for Artist)
  const trackPrefixMatch = baseName.match(/^(\d{1,3})\s*[-.]\s*(.+)$/);
  if (trackPrefixMatch) {
    hints.track = trackPrefixMatch[1].padStart(2, '0');
    hints.title = trackPrefixMatch[2].trim();
    return hints;
  }

  // Match "Artist - Title" (or "Artist - Album - Title")
  const parts = baseName.split(' - ').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) {
    if (!hints.artist && !isGenericPlaceholder(parts[0]) && !/^\d+$/.test(parts[0])) hints.artist = parts[0];
    if (!isGenericPlaceholder(parts[1])) hints.title = parts[1];
  } else if (parts.length >= 3) {
    if (!hints.artist && !isGenericPlaceholder(parts[0]) && !/^\d+$/.test(parts[0])) hints.artist = parts[0];
    if (!hints.title) hints.title = parts.slice(1).join(' - ');
  } else if (!/^(track\s*\d+|\d+|blank_tags.*|telegram_audio.*)$/i.test(baseName)) {
    hints.title = baseName;
  }

  return hints;
};

interface MbMatch {
  artist?: string;
  album?: string;
  title?: string;
  track?: string;
  year?: string;
  genre?: string;
  isrc?: string;
  releaseMbid?: string;
}

const pickBestRelease = (
  releases: any[] | undefined,
  preferredAlbum?: string
): { album?: string; track?: string; year?: string; releaseMbid?: string } => {
  if (!releases || releases.length === 0) return {};
  const normPrefAlbum = normalizeStr(preferredAlbum);
  // Prefer official albums matching preferredAlbum (if provided) with dates and media track numbers
  const scored = [...releases].sort((a, b) => {
    const aAlb = normPrefAlbum && normalizeStr(a.title) === normPrefAlbum ? 4 : 0;
    const bAlb = normPrefAlbum && normalizeStr(b.title) === normPrefAlbum ? 4 : 0;
    const aOfficial = a.status === 'Official' ? 2 : 0;
    const bOfficial = b.status === 'Official' ? 2 : 0;
    const aDate = a.date ? 1 : 0;
    const bDate = b.date ? 1 : 0;
    return (bAlb + bOfficial + bDate) - (aAlb + aOfficial + aDate);
  });

  const best = scored[0];
  let track: string | undefined;
  const media = best?.media?.[0];
  const trackObj = media?.track?.[0] || media?.tracks?.[0];
  if (trackObj?.number) {
    const num = parseInt(String(trackObj.number), 10);
    track = !isNaN(num) ? String(num).padStart(2, '0') : String(trackObj.number);
  } else if (media?.['track-offset'] !== undefined) {
    track = String(Number(media['track-offset']) + 1).padStart(2, '0');
  }

  return {
    album: best?.title || undefined,
    track,
    year: best?.date ? String(best.date).slice(0, 4) : undefined,
    releaseMbid: best?.id || undefined
  };
};

const lookupMusicBrainzByIsrc = async (isrc: string): Promise<MbMatch | null> => {
  const url = `${MB_BASE}/isrc/${encodeURIComponent(isrc.trim())}?fmt=json&inc=releases+artists+media`;
  const data = await scheduleMbFetch(url);
  const rec = data?.recordings?.[0];
  if (!rec) return null;

  const artist = rec['artist-credit']?.map((c: any) => `${c.name || c.artist?.name || ''}${c.joinphrase || ''}`).join('').trim();
  const relInfo = pickBestRelease(rec.releases);

  return {
    artist: artist || undefined,
    title: rec.title || undefined,
    album: relInfo.album,
    track: relInfo.track,
    year: relInfo.year,
    releaseMbid: relInfo.releaseMbid,
    isrc: isrc.trim()
  };
};

const lookupMusicBrainzRecording = async (
  artist: string | undefined,
  title: string | undefined,
  album: string | undefined,
  durationSec: number | null
): Promise<MbMatch | null> => {
  if (!artist || !title) return null;

  const queryParts: string[] = [
    `recording:"${title.replace(/"/g, '')}"`,
    `artist:"${artist.replace(/"/g, '')}"`
  ];
  if (album) queryParts.push(`release:"${album.replace(/"/g, '')}"`);

  const url = `${MB_BASE}/recording?query=${encodeURIComponent(queryParts.join(' AND '))}&limit=5&fmt=json`;
  const data = await scheduleMbFetch(url);
  const recordings = data?.recordings as any[] | undefined;
  if (!recordings || recordings.length === 0) return null;

  const normQueryTitle = normalizeStr(title);
  const normQueryArtist = normalizeStr(artist);

  for (const rec of recordings) {
    const score = Number(rec.score || 0);
    if (score < 80) continue;

    // Verify duration within ±3.5 seconds if both exist
    if (durationSec && rec.length) {
      const mbDurationSec = Number(rec.length) / 1000;
      if (Math.abs(mbDurationSec - durationSec) > 3.5) {
        continue;
      }
    }

    const recArtist = rec['artist-credit']?.map((c: any) => `${c.name || c.artist?.name || ''}${c.joinphrase || ''}`).join('').trim();
    const normRecTitle = normalizeStr(rec.title);
    const normRecArtist = normalizeStr(recArtist);

    const titleMatches = normRecTitle === normQueryTitle || normRecTitle.includes(normQueryTitle) || normQueryTitle.includes(normRecTitle);
    const artistMatches = Boolean(normQueryArtist) && (normRecArtist.includes(normQueryArtist) || normQueryArtist.includes(normRecArtist));

    if (!titleMatches || !artistMatches) continue;

    const relInfo = pickBestRelease(rec.releases, album);
    return {
      artist: recArtist || artist,
      title: rec.title || title,
      album: relInfo.album,
      track: relInfo.track,
      year: relInfo.year,
      releaseMbid: relInfo.releaseMbid,
      isrc: rec.isrcs?.[0] || undefined
    };
  }

  return null;
};

const runFpcalc = (filePath: string): Promise<{ duration: number; fingerprint: string } | null> => {
  return new Promise((resolve) => {
    execFile('fpcalc', ['-json', filePath], { timeout: 20000 }, (err, stdout) => {
      if (err || !stdout) {
        resolve(null);
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (parsed.fingerprint && parsed.duration) {
          resolve({ duration: Math.round(Number(parsed.duration)), fingerprint: parsed.fingerprint });
        } else {
          resolve(null);
        }
      } catch {
        resolve(null);
      }
    });
  });
};

const lookupAcoustId = async (filePath: string, apiKey: string): Promise<MbMatch | null> => {
  if (!apiKey.trim()) return null;
  const fp = await runFpcalc(filePath);
  if (!fp) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const body = new URLSearchParams({
      client: apiKey.trim(),
      duration: String(fp.duration),
      fingerprint: fp.fingerprint,
      meta: 'recordings releasegroups releases'
    });
    const res = await fetch(ACOUSTID_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
      body: body.toString(),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const top = data?.results?.[0];
    if (!top || Number(top.score || 0) < 0.85 || !top.recordings?.length) return null;

    const rec = top.recordings[0];
    const artist = rec.artists?.map((a: any) => a.name).join(', ');
    const release = rec.releasegroups?.[0]?.releases?.[0] || rec.releases?.[0];

    return {
      artist: artist || undefined,
      title: rec.title || undefined,
      album: rec.releasegroups?.[0]?.title || release?.title || undefined,
      releaseMbid: release?.id || undefined
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

// Bounded short-lived album cover cache to avoid redundant lookups across multi-track albums
const COVER_CACHE_TTL_MS = 10 * 60 * 1000;
const coverCache = new Map<string, { buffer: Buffer | null; expiresAt: number }>();

const getCachedAlbumCover = (artist: string, album: string): Buffer | null | undefined => {
  const key = `${normalizeStr(artist)}::${normalizeStr(album)}`;
  const entry = coverCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    coverCache.delete(key);
    return undefined;
  }
  return entry.buffer;
};

const setCachedAlbumCover = (artist: string, album: string, buffer: Buffer | null) => {
  if (coverCache.size >= 200) {
    const firstKey = coverCache.keys().next().value;
    if (firstKey !== undefined) coverCache.delete(firstKey);
  }
  const key = `${normalizeStr(artist)}::${normalizeStr(album)}`;
  coverCache.set(key, { buffer, expiresAt: Date.now() + COVER_CACHE_TTL_MS });
};

const findReleaseMbidForCover = async (artist: string, album: string): Promise<string | null> => {
  const query = `release:"${album.replace(/"/g, '')}" AND artist:"${artist.replace(/"/g, '')}"`;
  const url = `${MB_BASE}/release?query=${encodeURIComponent(query)}&limit=3&fmt=json`;
  const data = await scheduleMbFetch(url);
  const rel = data?.releases?.find((r: any) => Number(r.score || 0) >= 85);
  return rel?.id || null;
};

const fetchCoverArtBuffer = async (releaseMbid: string): Promise<Buffer | null> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${CAA_BASE}/release/${encodeURIComponent(releaseMbid)}/front-500`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal
    });
    if (!res.ok) return null;

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('image/jpeg') && !contentType.includes('image/png')) {
      return null;
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 5 * 1024 * 1024) {
      return null;
    }
    return Buffer.from(arrayBuf);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

export interface EnrichmentResult {
  artist: string | null;
  album: string | null;
  title: string | null;
  track: string | null;
  year: string | null;
  genre: string | null;
  isrc: string | null;
  coverBuffer: Buffer | null;
  tagsChanged: boolean;
  complete: boolean;
}

const metadataEnrichmentService = {
  resolveMetadata: async (
    filePath: string,
    current: ParsedFlacMetadata,
    originalFilename?: string | null
  ): Promise<EnrichmentResult> => {
    const settings = settingsModel.getAllSettings();
    const autoEnrich = settings['auto_enrich_metadata'] !== 'false';
    const autoCover = settings['auto_cover_art'] !== 'false';
    const acoustidKey = settings['acoustid_api_key'] || '';

    let artist = current.artist;
    let album = current.album;
    let title = current.title;
    let track = current.track;
    let year = current.year;
    const genre = current.genre;
    let isrc = current.isrc;

    const missingRequired = !artist || !album || !title;
    const hints = extractStructuralHints(filePath, originalFilename);

    let mbMatch: MbMatch | null = null;
    let releaseMbid: string | undefined;

    if (autoEnrich && missingRequired) {
      // 1. Exact ISRC lookup first
      if (isrc) {
        mbMatch = await lookupMusicBrainzByIsrc(isrc);
      }

      // 2. AcoustID audio fingerprint if configured and still missing title/artist
      if (!mbMatch && acoustidKey && ((!artist && !hints.artist) || (!title && !hints.title))) {
        mbMatch = await lookupAcoustId(filePath, acoustidKey);
      }

      // 3. MusicBrainz recording search using existing tags + filename/folder hints
      if (!mbMatch) {
        const searchArtist = artist || hints.artist;
        const searchTitle = title || hints.title;
        const searchAlbum = album || hints.album;
        if (searchTitle) {
          mbMatch = await lookupMusicBrainzRecording(searchArtist, searchTitle, searchAlbum, current.duration);
        }
      }

      if (mbMatch) {
        artist = artist || mbMatch.artist || null;
        album = album || mbMatch.album || null;
        title = title || mbMatch.title || null;
        track = track || mbMatch.track || null;
        year = year || mbMatch.year || null;
        isrc = isrc || mbMatch.isrc || null;
        releaseMbid = mbMatch.releaseMbid;
      }
    }

    // If still missing required tags, see if structural hints from /Artist/Album/Track - Title.flac complete the trio
    if ((!artist || !album || !title) && hints.artist && hints.album && hints.title) {
      artist = artist || hints.artist;
      album = album || hints.album;
      title = title || hints.title;
      track = track || hints.track || null;
    }

    // Optional Cover Art download if picture is missing and we have artist + album
    let coverBuffer: Buffer | null = null;
    if (autoEnrich && autoCover && !current.hasPicture && artist && album) {
      const cached = getCachedAlbumCover(artist, album);
      if (cached !== undefined) {
        coverBuffer = cached;
      } else {
        try {
          const targetMbid = releaseMbid || (await findReleaseMbidForCover(artist, album));
          if (targetMbid) {
            coverBuffer = await fetchCoverArtBuffer(targetMbid);
          }
          setCachedAlbumCover(artist, album, coverBuffer);
        } catch {
          coverBuffer = null;
        }
      }
    }

    const tagsChanged =
      artist !== current.artist ||
      album !== current.album ||
      title !== current.title ||
      track !== current.track ||
      year !== current.year ||
      isrc !== current.isrc ||
      Boolean(coverBuffer);

    const complete = Boolean(artist && album && title);

    return {
      artist,
      album,
      title,
      track,
      year,
      genre,
      isrc,
      coverBuffer,
      tagsChanged,
      complete
    };
  }
};

export default metadataEnrichmentService;
