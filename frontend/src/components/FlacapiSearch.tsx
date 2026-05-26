import { useState, useEffect } from 'react';
import useSWR from 'swr';
import { fetchApi } from '../services/api';
import toast from 'react-hot-toast';
import { Search, Download, Music, Radio, Loader, RefreshCw } from 'lucide-react';

const fetcher = (url: string) => fetchApi(url);

export default function FlacapiSearch({ stats, onDownloadSuccess }: { stats?: any; onDownloadSuccess?: () => void }) {
  const { data: settings } = useSWR('/settings', fetcher);
  
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [service, setService] = useState('apple-music');
  const [quality, setQuality] = useState('LOSSLESS');
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [pendingDownloadIds, setPendingDownloadIds] = useState<Set<string>>(new Set());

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

  // Sync downloadingIds with active progress data from the backend
  useEffect(() => {
    if (progressData) {
      setDownloadingIds(prev => {
        let changed = false;
        const next = new Set(prev);
        const nextPending = new Set(pendingDownloadIds);

        // Add active downloads from backend and clear from pending once they appear
        for (const trackId of Object.keys(progressData)) {
          if (!next.has(trackId)) {
            next.add(trackId);
            changed = true;
          }
          if (nextPending.has(trackId)) {
            nextPending.delete(trackId);
          }
        }

        if (nextPending.size !== pendingDownloadIds.size) {
          setPendingDownloadIds(nextPending);
        }

        // Remove completed/failed downloads (only if not currently pending/dispatched)
        for (const trackId of prev) {
          if (!progressData[trackId] && !nextPending.has(trackId)) {
            next.delete(trackId);
            changed = true;
            if (onDownloadSuccess) {
              onDownloadSuccess();
            }
          }
        }

        return changed ? next : prev;
      });
    }
  }, [progressData, pendingDownloadIds, onDownloadSuccess]);

  // Only render if flacapi_endpoint is configured
  if (!settings || !settings.flacapi_endpoint) {
    return null;
  }

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;

    setIsSearching(true);
    setResults([]);
    try {
      const data = await fetchApi('/flacapi/search', {
        method: 'POST',
        body: {
          service,
          query,
          options: { type: 'track' }
        }
      });
      setResults(data || []);
    } catch (err: any) {
      toast.error(err.message || 'Search failed');
    } finally {
      setIsSearching(false);
    }
  };

  const handleDownload = async (track: any) => {
    if (!track.isrc) {
      toast.error("Cannot download track: ISRC is missing.");
      return;
    }

    setDownloadingIds(prev => {
      const next = new Set(prev);
      next.add(track.id);
      return next;
    });
    setPendingDownloadIds(prev => {
      const next = new Set(prev);
      next.add(track.id);
      return next;
    });

    try {
      await fetchApi('/flacapi/download', {
        method: 'POST',
        body: {
          isrc: track.isrc,
          quality: quality,
          track_id: track.id
        }
      });
      toast.success(`Download dispatched successfully.`);
    } catch (err: any) {
      toast.error(err.message || 'Download initiation failed.');
      setDownloadingIds(prev => {
        const next = new Set(prev);
        next.delete(track.id);
        return next;
      });
      setPendingDownloadIds(prev => {
        const next = new Set(prev);
        next.delete(track.id);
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
              <div style={{ display: 'flex', gap: '12px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '6px' }}>Search Provider</label>
                  <select 
                    className="form-select" 
                    value={service}
                    onChange={(e) => setService(e.target.value)}
                    style={{ width: '100%', fontSize: '0.9rem', padding: '10px' }}
                    disabled={isDownloading}
                  >
                    <option value="apple-music">Apple Music</option>
                    <option value="spotify-web">Spotify Web</option>
                    <option value="tidal-web">Tidal</option>
                    <option value="qobuz-web">Qobuz</option>
                  </select>
                </div>
                <div style={{ flex: 1 }}>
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
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input 
                  type="text" 
                  className="form-input" 
                  placeholder={isDownloading ? "Download in progress..." : "Search track or artist..."}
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
              {results.length > 0 ? results.map((track) => (
                <div key={track.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.05)', borderRadius: '8px' }}>
                  {track.images ? (
                    <img src={track.images} alt={track.name} style={{ width: '48px', height: '48px', borderRadius: '6px', objectFit: 'cover' }} />
                  ) : (
                    <div style={{ width: '48px', height: '48px', borderRadius: '6px', background: 'rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Music size={20} color="rgba(255,255,255,0.5)" />
                    </div>
                  )}
                  
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.9rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={track.name}>
                      {track.name}
                    </div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={track.artists}>
                      {track.artists}
                    </div>
                  </div>

                  <button 
                    className="btn-primary" 
                    style={{ 
                      padding: '6px 12px', 
                      fontSize: '0.8rem', 
                      width: '105px',
                      flexShrink: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: downloadingIds.has(track.id) 
                        ? 'rgba(161, 100, 223, 0.2)' 
                        : downloadingIds.size > 0 
                          ? 'rgba(255,255,255,0.02)' 
                          : 'rgba(255,255,255,0.08)',
                      color: downloadingIds.size > 0 && !downloadingIds.has(track.id) ? 'var(--text-muted)' : 'inherit',
                      cursor: downloadingIds.size > 0 ? 'not-allowed' : 'pointer',
                      position: 'relative', 
                      overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.05)'
                    }}
                    onClick={() => handleDownload(track)}
                    disabled={downloadingIds.size > 0 || !track.isrc}
                    title={!track.isrc ? "ISRC not available for this track" : downloadingIds.has(track.id) ? "Downloading..." : downloadingIds.size > 0 ? "Another download is in progress" : "Download to staging"}
                  >
                    {downloadingIds.has(track.id) && (
                      <div 
                        style={{ 
                          position: 'absolute', 
                          top: 0, 
                          left: 0, 
                          bottom: 0, 
                          right: 0,
                          background: 'rgba(161, 100, 223, 0.15)', 
                          zIndex: 0 
                        }} 
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', gap: '4px' }}>
                      {downloadingIds.has(track.id) ? <Loader size={14} className="spin" /> : <Download size={14} />} 
                      {downloadingIds.has(track.id) ? 
                        (progressData?.[track.id]?.status === 'finalizing' ? 'Finalizing' : 'In Progress') : 
                        'Download'
                      }
                    </span>
                  </button>
                </div>
              )) : (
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
