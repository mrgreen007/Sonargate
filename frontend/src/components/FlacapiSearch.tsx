import { useState, useEffect } from 'react';
import useSWR from 'swr';
import { fetchApi } from '../services/api';
import toast from 'react-hot-toast';
import { Search, Download, Music, Radio, Loader, RefreshCw } from 'lucide-react';

const fetcher = (url: string) => fetchApi(url);

const FLACAPI_SEARCH_PROVIDERS = [
  { id: 'tidal-web', label: 'Tidal' },
  { id: 'qobuz-web', label: 'Qobuz' },
  { id: 'deezer', label: 'Deezer' },
  { id: 'apple-music', label: 'Apple Music (Catalog)' },
  { id: 'spotify-web', label: 'Spotify Web (Catalog)' },
  { id: 'amazon', label: 'Amazon Music' },
  { id: 'beatport', label: 'Beatport' },
  { id: 'ytmusic-spotiflac', label: 'YouTube Music' },
  { id: 'soundcloud', label: 'SoundCloud' },
  { id: 'jiosaavn', label: 'JioSaavn' },
  { id: 'jellyfin', label: 'Jellyfin' }
];

const FLACAPI_DOWNLOAD_PROVIDERS = [
  { id: '', label: 'Auto (Server Priority)' },
  { id: 'tidal-web', label: 'Tidal' },
  { id: 'qobuz-web', label: 'Qobuz' },
  { id: 'deezer', label: 'Deezer' },
  { id: 'amazon', label: 'Amazon Music' },
  { id: 'beatport', label: 'Beatport' },
  { id: 'ytmusic-spotiflac', label: 'YouTube Music' },
  { id: 'soundcloud', label: 'SoundCloud' },
  { id: 'jiosaavn', label: 'JioSaavn' },
  { id: 'jellyfin', label: 'Jellyfin' }
];

const normalizeTrackMeta = (track: any) => {
  const trackName = typeof track?.name === 'string' ? track.name : typeof track?.title === 'string' ? track.title : '';
  const rawArtists = track?.artists ?? track?.artist;
  const artistName =
    typeof rawArtists === 'string'
      ? rawArtists
      : Array.isArray(rawArtists)
        ? rawArtists.map((a) => (typeof a === 'string' ? a : a?.name || '')).filter(Boolean).join(', ')
        : rawArtists?.name
          ? String(rawArtists.name)
          : '';
  const albumName =
    typeof track?.album_name === 'string'
      ? track.album_name
      : typeof track?.album === 'string'
        ? track.album
        : track?.album?.name || '';
  const coverUrl =
    (typeof track?.images === 'string' && track.images) ||
    (typeof track?.cover_url === 'string' && track.cover_url) ||
    track?.album?.images?.[0]?.url ||
    '';
  const trackKey = String(track?.id || track?.isrc || `${artistName}-${trackName}`);

  return { trackName, artistName, albumName, coverUrl, trackKey };
};

export default function FlacapiSearch({ stats, onDownloadSuccess }: { stats?: any; onDownloadSuccess?: () => void }) {
  const { data: settings } = useSWR('/settings', fetcher);
  
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [service, setService] = useState('tidal-web');
  const [downloadService, setDownloadService] = useState('');
  const [quality, setQuality] = useState('LOSSLESS');
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [pendingDownloadIds, setPendingDownloadIds] = useState<Record<string, number>>({});

  // Health check state
  const [healthStatus, setHealthStatus] = useState<string>('checking');
  const [healthDetail, setHealthDetail] = useState<string>('');
  const [isCheckingHealth, setIsCheckingHealth] = useState<boolean>(false);

  // Poll progress is now managed by stats polled from the Dashboard parent
  const progressData = stats?.activeDownloads;
  const isDownloading = downloadingIds.size > 0;

  const checkHealth = async () => {
    setIsCheckingHealth(true);
    try {
      const data = await fetchApi('/flacapi/health');
      setHealthStatus(data.status || 'offline');
      setHealthDetail(data.detail || '');
    } catch (err: any) {
      setHealthStatus('offline');
      setHealthDetail(err.message || 'Failed to reach health endpoint.');
    } finally {
      setIsCheckingHealth(false);
    }
  };

  // Run health check on mount
  useEffect(() => {
    checkHealth();
  }, []);

  // Prevent body scroll when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  // Sync downloadingIds with active progress data from the backend (keep side effects outside state updaters)
  useEffect(() => {
    const now = Date.now();
    const nextDownloading = new Set<string>();
    const nextPending: Record<string, number> = { ...pendingDownloadIds };
    let pendingChanged = false;

    if (progressData) {
      for (const [trackId, entry] of Object.entries<any>(progressData)) {
        if (entry?.is_downloading) {
          nextDownloading.add(trackId);
          if (trackId in nextPending) {
            delete nextPending[trackId];
            pendingChanged = true;
          }
        } else if (trackId in nextPending) {
          // Download already settled/failed (e.g. verification_required before first UI poll)
          delete nextPending[trackId];
          pendingChanged = true;
        }
      }
    }

    for (const [trackId, dispatchedAt] of Object.entries(nextPending)) {
      if (now - dispatchedAt > 15000) {
        delete nextPending[trackId];
        pendingChanged = true;
      } else {
        nextDownloading.add(trackId);
      }
    }

    const finishedAny = Array.from(downloadingIds).some((id) => !nextDownloading.has(id));
    const downloadingChanged =
      nextDownloading.size !== downloadingIds.size ||
      Array.from(nextDownloading).some((id) => !downloadingIds.has(id));

    if (pendingChanged) {
      setPendingDownloadIds(nextPending);
    }
    if (downloadingChanged) {
      setDownloadingIds(nextDownloading);
    }
    if (finishedAny && onDownloadSuccess) {
      onDownloadSuccess();
    }
  }, [progressData, downloadingIds, pendingDownloadIds, onDownloadSuccess]);

  // Only render if flacapi_endpoint is configured
  if (!settings || !settings.flacapi_endpoint) {
    return null;
  }

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    setIsSearching(true);
    setResults([]);
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        const resolved = await fetchApi('/flacapi/catalog/resolve-url', {
          method: 'POST',
          body: { url: trimmed }
        });
        const normalized = Array.isArray(resolved)
          ? resolved
          : Array.isArray(resolved?.tracks)
            ? resolved.tracks
            : resolved?.track
              ? [resolved.track]
              : resolved?.id || resolved?.name
                ? [resolved]
                : [];
        setResults(normalized);
      } else {
        const data = await fetchApi('/flacapi/search', {
          method: 'POST',
          body: {
            service,
            query: trimmed,
            options: { type: 'track' }
          }
        });
        setResults(Array.isArray(data) ? data : []);
      }
    } catch (err: any) {
      toast.error(err.message || 'Search failed');
    } finally {
      setIsSearching(false);
    }
  };

  const handleDownload = async (track: any) => {
    const { trackName, artistName, albumName, trackKey } = normalizeTrackMeta(track);

    if (!track.isrc && (!trackName || !artistName)) {
      toast.error('Cannot download track: missing both ISRC and track/artist metadata.');
      return;
    }

    setDownloadingIds(prev => {
      const next = new Set(prev);
      next.add(trackKey);
      return next;
    });
    setPendingDownloadIds(prev => ({ ...prev, [trackKey]: Date.now() }));

    try {
      await fetchApi('/flacapi/download', {
        method: 'POST',
        body: {
          isrc: track.isrc || undefined,
          track_name: trackName || undefined,
          artist_name: artistName || undefined,
          album_name: albumName || undefined,
          quality,
          service: downloadService || undefined,
          track_id: trackKey
        }
      });
      toast.success(`Download dispatched successfully.`);
    } catch (err: any) {
      toast.error(err.message || 'Download initiation failed.');
      setDownloadingIds(prev => {
        const next = new Set(prev);
        next.delete(trackKey);
        return next;
      });
      setPendingDownloadIds(prev => {
        const next = { ...prev };
        delete next[trackKey];
        return next;
      });
    }
  };

  const getHealthColor = () => {
    if (healthStatus === 'ok') return '#10b981'; // Green
    if (healthStatus === 'degraded') return '#f59e0b'; // Yellow
    return '#ef4444'; // Red (offline / maintenance)
  };

  return (
    <>
      <div 
        className="glass-panel" 
        onClick={() => setIsOpen(true)}
        style={{ 
          display: 'flex', 
          alignItems: 'center', 
          gap: '12px', 
          padding: '16px', 
          cursor: 'pointer',
          transition: 'transform 0.2s, box-shadow 0.2s',
          border: '1px solid rgba(255,255,255,0.08)'
        }}
        onMouseEnter={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
        onMouseLeave={(e) => e.currentTarget.style.transform = 'translateY(0)'}
      >
        <div style={{ background: 'linear-gradient(135deg, #a164df 0%, #7625df 100%)', padding: '10px', borderRadius: '12px', boxShadow: '0 8px 16px rgba(118, 37, 223, 0.3)' }}>
          <Radio size={24} color="white" />
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 600 }}>Flacapi Search</h2>
            <div 
              style={{ 
                width: '8px', 
                height: '8px', 
                borderRadius: '50%', 
                backgroundColor: getHealthColor(), 
                boxShadow: `0 0 6px ${getHealthColor()}`,
                transition: 'background-color 0.3s ease'
              }}
              title={healthDetail ? `Flacapi Status: ${healthStatus.toUpperCase()}\n${healthDetail}` : `Flacapi Status: ${healthStatus.toUpperCase()}`}
            />
          </div>
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.85rem' }}>Find and download LOSSLESS music</p>
        </div>
        <Search size={20} color="var(--text-muted)" />
      </div>

      {isOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(5, 8, 20, 0.85)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000}} onClick={() => setIsOpen(false)}>
          <div 
            className="glass-panel" 
            style={{ width: '600px', maxWidth: '90%', display: 'flex', flexDirection: 'column', gap: '20px', padding: '24px', maxHeight: '85vh', overflow: 'hidden' }} 
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'linear-gradient(135deg, #a164df 0%, #7625df 100%)', padding: '8px', borderRadius: '10px' }}>
                  <Radio size={20} color="white" />
                </div>
                <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 600 }}>Search Catalog</h2>
                
                {/* Health Check Circle inside Modal */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: '6px' }}>
                  <div 
                    style={{ 
                      width: '10px', 
                      height: '10px', 
                      borderRadius: '50%', 
                      backgroundColor: getHealthColor(), 
                      boxShadow: `0 0 8px ${getHealthColor()}`,
                      cursor: 'pointer'
                    }}
                    onClick={checkHealth}
                    title={`Click to recheck status. Current: ${healthStatus.toUpperCase()}${healthDetail ? ` - ${healthDetail}` : ''}`}
                  />
                  <button 
                    onClick={checkHealth}
                    disabled={isCheckingHealth}
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '4px', display: 'flex', alignItems: 'center' }}
                    title="Recheck service status"
                  >
                    <RefreshCw size={12} className={isCheckingHealth ? 'spin' : ''} />
                  </button>
                </div>
              </div>
              <button onClick={() => setIsOpen(false)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '1.2rem' }}>&times;</button>
            </div>

            {isDownloading && (
              <div style={{
                background: 'rgba(161, 100, 223, 0.1)',
                border: '1px solid rgba(161, 100, 223, 0.2)',
                borderRadius: '8px',
                padding: '10px 14px',
                fontSize: '0.85rem',
                color: '#c084fc',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}>
                <Loader size={16} className="spin" style={{ color: '#c084fc' }} />
                <span>A download is currently in progress. The search interface is read-only.</span>
              </div>
            )}

            <form onSubmit={handleSearch} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: '140px' }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '6px' }}>Search Provider</label>
                  <select 
                    className="form-select" 
                    value={service}
                    onChange={(e) => setService(e.target.value)}
                    style={{ width: '100%', fontSize: '0.9rem', padding: '10px' }}
                    disabled={isDownloading}
                  >
                    {FLACAPI_SEARCH_PROVIDERS.map(p => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div style={{ flex: 1, minWidth: '140px' }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '6px' }}>Download Source</label>
                  <select 
                    className="form-select" 
                    value={downloadService}
                    onChange={(e) => setDownloadService(e.target.value)}
                    style={{ width: '100%', fontSize: '0.9rem', padding: '10px' }}
                    disabled={isDownloading}
                  >
                    {FLACAPI_DOWNLOAD_PROVIDERS.map(p => (
                      <option key={p.id || 'auto'} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div style={{ flex: 1, minWidth: '140px' }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '6px' }}>Download Quality</label>
                  <select 
                    className="form-select" 
                    value={quality}
                    onChange={(e) => setQuality(e.target.value)}
                    style={{ width: '100%', fontSize: '0.9rem', padding: '10px' }}
                    disabled={isDownloading}
                  >
                    <option value="LOSSLESS">LOSSLESS</option>
                    <option value="HI_RES_LOSSLESS">HI-RES LOSSLESS</option>
                    <option value="HI_RES">HI-RES</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input 
                  type="text" 
                  className="form-input" 
                  placeholder={isDownloading ? "Download in progress..." : "Search track, artist, or paste track URL..."}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  style={{ flex: 1, fontSize: '0.9rem', padding: '10px' }}
                  disabled={isDownloading}
                  autoFocus
                />
                <button type="submit" className="btn-primary" disabled={isSearching || isDownloading} style={{ padding: '10px 20px', background: 'var(--primary)' }}>
                  {isSearching ? <Loader size={18} className="spin" /> : <Search size={18} />} Search
                </button>
              </div>
            </form>

            {/* Results List */}
            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', paddingRight: '4px', minHeight: '150px' }}>
              {results.length > 0 ? results.map((track, idx) => {
                const { trackName, artistName, coverUrl, trackKey } = normalizeTrackMeta(track);
                const canDownload = Boolean(track.isrc || (trackName && artistName));
                const activeEntry = progressData?.[trackKey];
                const isThisDownloading = downloadingIds.has(trackKey);
                const pct = typeof activeEntry?.progress === 'number' ? Math.round(activeEntry.progress) : 0;

                return (
                <div key={`${trackKey}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.05)', borderRadius: '8px' }}>
                  {coverUrl ? (
                    <img src={coverUrl} alt={trackName} style={{ width: '48px', height: '48px', borderRadius: '6px', objectFit: 'cover' }} />
                  ) : (
                    <div style={{ width: '48px', height: '48px', borderRadius: '6px', background: 'rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Music size={20} color="rgba(255,255,255,0.5)" />
                    </div>
                  )}
                  
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.9rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={trackName}>
                      {trackName}
                    </div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={artistName}>
                      {artistName}
                    </div>
                  </div>

                  <button 
                    className="btn-primary" 
                    style={{ 
                      padding: '6px 12px', 
                      fontSize: '0.8rem', 
                      width: '112px',
                      flexShrink: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: isThisDownloading 
                        ? 'rgba(161, 100, 223, 0.2)' 
                        : downloadingIds.size > 0 
                          ? 'rgba(255,255,255,0.02)' 
                          : 'rgba(255,255,255,0.08)',
                      color: downloadingIds.size > 0 && !isThisDownloading ? 'var(--text-muted)' : 'inherit',
                      cursor: downloadingIds.size > 0 || !canDownload ? 'not-allowed' : 'pointer',
                      position: 'relative', 
                      overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.05)'
                    }}
                    onClick={() => handleDownload(track)}
                    disabled={downloadingIds.size > 0 || !canDownload}
                    title={
                      !canDownload
                        ? 'Missing ISRC and track/artist metadata'
                        : isThisDownloading
                          ? `${activeEntry?.stage || activeEntry?.status || 'downloading'}${activeEntry?.speed_mbps ? ` (${activeEntry.speed_mbps} MB/s)` : ''}`
                          : downloadingIds.size > 0
                            ? 'Another download is in progress'
                            : 'Download to staging'
                    }
                  >
                    {isThisDownloading && (
                      <div 
                        style={{ 
                          position: 'absolute', 
                          top: 0, 
                          left: 0, 
                          bottom: 0, 
                          width: `${Math.min(100, Math.max(0, pct))}%`,
                          background: 'rgba(161, 100, 223, 0.25)', 
                          transition: 'width 0.3s ease',
                          zIndex: 0 
                        }} 
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', gap: '4px' }}>
                      {isThisDownloading ? <Loader size={14} className="spin" /> : <Download size={14} />} 
                      {isThisDownloading ? 
                        (activeEntry?.status === 'finalizing' ? 'Finalizing' : pct > 0 ? `${pct}%` : 'In Progress') : 
                        'Download'
                      }
                    </span>
                  </button>
                </div>
                );
              }) : (
                !isSearching && query && <div style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '40px' }}>No results found</div>
              )}
            </div>
          </div>
        </div>
      )}

      <style>{`
        .spin {
          animation: spin 1s linear infinite;
        }
        @keyframes spin { 100% { transform: rotate(360deg); } }
      `}</style>
    </>
  );
}
