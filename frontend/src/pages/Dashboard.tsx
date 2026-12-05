import { useState, useRef, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { fetchApi, uploadWithProgress } from '../services/api';
import useSWR from 'swr';
import { LogOut, Activity, Settings as SettingsIcon, UploadCloud, FileAudio, CheckCircle, XCircle, Clock, AlertTriangle, Edit2, Trash2, Database, Zap, Loader, RefreshCw, FolderSync } from 'lucide-react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import TelegramIntegration from '../components/TelegramIntegration';
import FlacapiSearch from '../components/FlacapiSearch';

const fetcher = (url: string) => fetchApi(url);

const formatSize = (bytes: number) => {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const StatsCard = ({ title, value, subValue, icon: Icon, color, loading, status, progress }: any) => (
  <div className="glass-panel" style={{ 
    padding: '24px', 
    display: 'flex', 
    flexDirection: 'column', 
    gap: '12px',
    background: `linear-gradient(135deg, ${color}10 0%, rgba(255,255,255,0.02) 100%)`,
    border: '1px solid rgba(255,255,255,0.05)',
    position: 'relative',
    overflow: 'hidden',
    transition: 'transform 0.2s ease, box-shadow 0.2s ease'
  }}>
    <div style={{ 
      position: 'absolute', 
      top: '-10px', 
      right: '-10px', 
      opacity: 0.05,
      transform: 'rotate(-15deg)'
    }}>
      <Icon size={100} color={color} />
    </div>
    
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <div style={{ background: `${color}20`, padding: '8px', borderRadius: '10px' }}>
        <Icon size={20} color={color} />
      </div>
      {status && (
         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color, fontSize: '0.75rem', fontWeight: 600, background: `${color}15`, padding: '4px 10px', borderRadius: '20px' }}>
           {status === 'active' && <div style={{ width: '6px', height: '6px', borderRadius: '50%', background: color, boxShadow: `0 0 8px ${color}`, animation: 'pulse 1.5s infinite' }} />}
           {status === 'active' ? 'PROCESSING' : 'IDLE'}
         </div>
      )}
    </div>
    
    <div>
      <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{title}</div>
      <div style={{ fontSize: '1.8rem', fontWeight: 700, margin: '4px 0', display: 'flex', alignItems: 'baseline', gap: '8px' }}>
        {loading ? <span style={{ opacity: 0.5 }}>...</span> : value}
        {subValue && !loading && <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: 400 }}>{subValue}</span>}
      </div>
      
      {progress > 0 && (
        <div style={{ marginTop: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', marginBottom: '4px', color: 'var(--text-muted)' }}>
            <span>Downloading...</span>
            <span>{progress}%</span>
          </div>
          <div style={{ width: '100%', height: '4px', background: 'rgba(255,255,255,0.05)', borderRadius: '2px', overflow: 'hidden' }}>
            <div style={{ width: `${progress}%`, height: '100%', background: color, transition: 'width 0.3s ease' }} />
          </div>
        </div>
      )}
    </div>
  </div>
);

export default function Dashboard() {
  const { user, logout } = useAuth();
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [editingJob, setEditingJob] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load initial value from localStorage if exists and not older than 5 minutes
  const [globalVerifyJob, setGlobalVerifyJob] = useState<any | null>(() => {
    try {
      const stored = localStorage.getItem('sonargate_verify_job');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && parsed.timestamp && Date.now() - parsed.timestamp < 5 * 60 * 1000) {
          return parsed;
        }
      }
    } catch (_e) {}
    return null;
  });
  const [isVerifyModalOpen, setIsVerifyModalOpen] = useState(false);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 500);
    return () => clearTimeout(timer);
  }, [search]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setPage(1);
  }, [statusFilter, sourceFilter, debouncedSearch, limit]);

  const queryParams = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    status: statusFilter,
    source: sourceFilter,
    search: debouncedSearch
  });

  // Poll stats every 2 seconds
  const { data: stats, isLoading: statsLoading, mutate: mutateStats } = useSWR('/ingest/stats', fetcher, { refreshInterval: 2000 });
  const libraryScan = stats?.libraryScan;
  const isLibraryScanning = Boolean(libraryScan?.isScanning);
  const isSyncing = stats?.activeSyncCount > 0 || isLibraryScanning || ((stats?.queue?.length || 0) + (stats?.queue?.running || 0)) > 0;
  const wasScanningRef = useRef(false);
  const userTriggeredScanRef = useRef(false);

  // Sync stats.activeDownloads challenges to globalVerifyJob without force-closing an open VerificationModal
  useEffect(() => {
    if (!stats?.activeDownloads) return;
    const activeChallengeJob = Object.values(stats.activeDownloads).find(
      (job: any) => job.pending_auth && job.pending_auth.length > 0
    ) as any;

    if (activeChallengeJob) {
      const newJob = {
        id: activeChallengeJob.jobId,
        original_filename: activeChallengeJob.original_filename,
        pending_auth: activeChallengeJob.pending_auth,
        timestamp: Date.now()
      };
      setGlobalVerifyJob(newJob);
      localStorage.setItem('sonargate_verify_job', JSON.stringify(newJob));
    } else if (globalVerifyJob && !isVerifyModalOpen) {
      // Clear verification prompt once the modal is closed and no backend challenges remain
      const activeJob = Object.values(stats.activeDownloads).find(
        (job: any) => job.jobId === globalVerifyJob.id
      ) as any;
      if (!activeJob || !activeJob.pending_auth || activeJob.pending_auth.length === 0) {
        setGlobalVerifyJob(null);
        localStorage.removeItem('sonargate_verify_job');
      }
    }
  }, [stats?.activeDownloads, globalVerifyJob?.id, isVerifyModalOpen]);

  // Expiration effect
  useEffect(() => {
    if (!globalVerifyJob) return;
    const timeLeft = 5 * 60 * 1000 - (Date.now() - globalVerifyJob.timestamp);
    if (timeLeft <= 0) {
      setGlobalVerifyJob(null);
      localStorage.removeItem('sonargate_verify_job');
      setIsVerifyModalOpen(false);
      return;
    }
    const timer = setTimeout(() => {
      setGlobalVerifyJob(null);
      localStorage.removeItem('sonargate_verify_job');
      setIsVerifyModalOpen(false);
    }, timeLeft);
    return () => clearTimeout(timer);
  }, [globalVerifyJob]);

  // Poll ledger every 2 seconds
  const { data: ledgerData, mutate } = useSWR(`/ingest/ledger?${queryParams.toString()}`, fetcher, { refreshInterval: 2000 });
  const ledger = ledgerData?.jobs || [];
  const pagination = ledgerData?.pagination || { currentPage: 1, totalPages: 1, totalCount: 0 };

  // Refresh ledger and notify when a library scan finishes
  useEffect(() => {
    if (wasScanningRef.current && !isLibraryScanning && libraryScan?.lastScanAt) {
      mutate();
      if (libraryScan.error) {
        toast.error(libraryScan.error);
      } else {
        const totalChanged =
          (libraryScan.added || 0) +
          (libraryScan.updated || 0) +
          (libraryScan.reconciled || 0) +
          (libraryScan.duplicatesRemoved || 0);
        if (userTriggeredScanRef.current || totalChanged > 0) {
          toast.success(
            `Library scan complete: +${libraryScan.added || 0} indexed, ${libraryScan.updated || 0} refreshed, ${libraryScan.duplicatesRemoved || 0} duplicates removed.`
          );
        }
      }
      userTriggeredScanRef.current = false;
    }
    wasScanningRef.current = isLibraryScanning;
  }, [isLibraryScanning, libraryScan, mutate]);

  const handleLibraryScan = async (refresh: boolean) => {
    try {
      userTriggeredScanRef.current = true;
      const res = await fetchApi(`/ingest/scan?refresh=${refresh ? 'true' : 'false'}`, { method: 'POST' });
      toast.success(res.message);
      mutateStats();
    } catch (err: any) {
      userTriggeredScanRef.current = false;
      toast.error(err.message || 'Failed to start library scan');
    }
  };

  const handleDrag = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setIsDragging(true);
    } else if (e.type === 'dragleave') {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileUpload(Array.from(e.dataTransfer.files));
    }
  };

  const handleFileSelect = (e: any) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFileUpload(Array.from(e.target.files));
    }
  };

  const handleFileUpload = async (files: File[]) => {
    const validFiles = files.filter(f => f.name.toLowerCase().endsWith('.flac') || f.name.toLowerCase().endsWith('.m4a'));
    
    if (validFiles.length === 0) {
      toast.error('No valid .flac or .m4a files found');
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    const formData = new FormData();
    validFiles.forEach(file => {
      formData.append('files', file);
    });

    try {
      const resp = await uploadWithProgress('/ingest/local', formData, (percent) => {
        setUploadProgress(percent);
      });
      toast.success(resp.message);
      mutate(); // Immediately refresh ledger SWR cache
    } catch (err: any) {
      toast.error(err.message || 'Upload failed');
    } finally {
      setUploading(false);
      setUploadProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = ''; // reset
    }
  };

  // Status Badge Component
  const StatusBadge = ({ job }: { job: any }) => {
    let color = '#8b92a5';
    let Icon = Clock;
    const status = job.status;
    
    if (status === 'COMPLETED') { color = 'var(--success)'; Icon = CheckCircle; }
    if (status === 'FAILED') { color = 'var(--error)'; Icon = XCircle; }
    if (status === 'PENDING') { color = '#ffb34e'; Icon = Clock; }
    if (status === 'ACTION_NEEDED') { color = 'var(--primary)'; Icon = AlertTriangle; }
    if (status === 'MISSING') { color = '#ff8c42'; Icon = AlertTriangle; }

    if (status === 'DOWNLOADING') {
      return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#a164df', fontSize: '0.85rem', fontWeight: 600 }}>
          <Loader size={14} className="spin" /> DOWNLOADING
        </span>
      );
    }

    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color, fontSize: '0.85rem', fontWeight: 600 }}>
        <Icon size={14} /> {status === 'ACTION_NEEDED' ? 'MANUAL EDIT' : status}
      </span>
    );
  };

  return (
    <>
      <div style={{ padding: '40px', maxWidth: '1200px', margin: '0 auto' }}>
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '32px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ background: 'var(--primary)', padding: '12px', borderRadius: '12px' }}>
            <Activity size={24} color="white" />
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.5rem' }}>Sonargate Gateway</h2>
            <p style={{ margin: 0, color: 'var(--text-muted)' }}>Welcome back, @{user?.username}</p>
          </div>
        </div>
        
        <div style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
          {globalVerifyJob && (
            <button 
              onClick={() => setIsVerifyModalOpen(true)} 
              className="btn-primary" 
              style={{ background: 'linear-gradient(135deg, #a164df 0%, #7625df 100%)', color: 'white', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}
            >
              <AlertTriangle size={16} /> Verify Session
            </button>
          )}
          <Link to="/settings" style={{ textDecoration: 'none' }}>
            <button className="btn-primary" style={{ background: 'rgba(255, 255, 255, 0.1)', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <SettingsIcon size={18} /> Settings
            </button>
          </Link>
          <button onClick={logout} className="btn-primary" style={{ background: 'rgba(255, 78, 78, 0.1)', color: 'var(--error)', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <LogOut size={18} /> Logout
          </button>
        </div>
      </div>

      <style>{`
        @keyframes pulse {
          0% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.4; transform: scale(1.2); }
          100% { opacity: 1; transform: scale(1); }
        }
      `}</style>
      
      {/* Stats Overview Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '20px', marginBottom: '32px' }}>
        <StatsCard 
          title="Music Library" 
          value={stats?.totalMusic} 
          subValue={formatSize(stats?.totalSize || 0)} 
          icon={Database} 
          color="#4e8eff" 
          loading={statsLoading}
        />
        <StatsCard 
          title="Ingestion Queue" 
          value={stats?.pending} 
          status={isSyncing ? 'active' : 'idle'}
          progress={stats?.downloadProgress}
          icon={Zap} 
          color="#ffb34e" 
          loading={statsLoading}
        />
        <StatsCard 
          title="Manual Action" 
          value={stats?.actionNeeded} 
          icon={AlertTriangle} 
          color={stats?.actionNeeded > 0 ? '#4e8eff' : '#8b92a5'} 
          loading={statsLoading}
        />
        <StatsCard 
          title="Failed Ingests" 
          value={stats?.failed} 
          icon={XCircle} 
          color={stats?.failed > 0 ? '#ff4e4e' : '#8b92a5'} 
          loading={statsLoading}
        />
      </div>
      
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '32px' }}>
        {/* Local Ingestion Dropzone */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
          <FlacapiSearch stats={stats} onDownloadSuccess={() => mutate()} />
          <div 
            className="glass-panel" 
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
            style={{ 
              display: 'flex', 
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: '300px',
              border: isDragging ? '2px dashed var(--primary)' : '1px solid var(--glass-border)',
              background: isDragging ? 'rgba(78, 142, 255, 0.1)' : 'var(--glass-bg)',
              transition: 'all 0.3s ease',
              cursor: 'pointer'
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleFileSelect} 
              accept=".flac,.m4a" 
              multiple
              style={{ display: 'none' }} 
            />
            <UploadCloud size={48} color={isDragging ? 'var(--primary)' : 'var(--text-muted)'} style={{ marginBottom: '16px' }} />
            <h3 style={{ margin: '0 0 8px 0' }}>{uploading ? 'Processing Batch...' : 'Bulk Upload Media'}</h3>
            <p style={{ color: 'var(--text-muted)', textAlign: 'center', fontSize: '0.9rem', marginBottom: uploading && uploadProgress > 0 ? '16px' : '0' }}>
              {uploading ? 'Transferring files to staging...' : 'Drag & drop files/folders or click to browse'}
            </p>
            {uploading && uploadProgress > 0 && (
              <div style={{ width: '80%', maxWidth: '300px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', marginBottom: '4px', color: 'var(--text-muted)' }}>
                  <span>Uploading...</span>
                  <span>{uploadProgress}%</span>
                </div>
                <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.05)', borderRadius: '3px', overflow: 'hidden' }}>
                  <div style={{ width: `${uploadProgress}%`, height: '100%', background: 'var(--primary)', transition: 'width 0.2s ease' }} />
                </div>
              </div>
            )}
          </div>

          {/* --- Integrations Pane --- */}
          <TelegramIntegration />
        </div>

        {/* Live Ledger Activity */}
        <div className="glass-panel" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ paddingBottom: '16px', borderBottom: '1px solid var(--glass-border)', marginBottom: '16px', flexShrink: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '12px', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}><FileAudio size={20} /> Ingestion Ledger</h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {isLibraryScanning && (
                  <span style={{ fontSize: '0.78rem', color: '#10b981', display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'rgba(16, 185, 129, 0.12)', padding: '4px 10px', borderRadius: '999px' }}>
                    <Loader size={12} className="spin" />
                    {libraryScan.mode === 'refresh' ? 'Refreshing' : 'Scanning'} {libraryScan.processedFiles}/{libraryScan.totalFiles}
                  </span>
                )}
                <button
                  onClick={() => handleLibraryScan(false)}
                  disabled={isLibraryScanning}
                  title="Index untracked files already in /library"
                  style={{
                    background: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid rgba(16, 185, 129, 0.25)',
                    color: '#34d399',
                    borderRadius: '6px',
                    padding: '5px 10px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    opacity: isLibraryScanning ? 0.6 : 1
                  }}
                >
                  <FolderSync size={13} /> Scan Library
                </button>
                <button
                  onClick={() => handleLibraryScan(true)}
                  disabled={isLibraryScanning}
                  title="Re-verify metadata, fetch missing tags/covers, standardize paths, and remove duplicates"
                  style={{
                    background: 'rgba(78, 142, 255, 0.12)',
                    border: '1px solid rgba(78, 142, 255, 0.25)',
                    color: 'var(--primary)',
                    borderRadius: '6px',
                    padding: '5px 10px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    opacity: isLibraryScanning ? 0.6 : 1
                  }}
                >
                  <RefreshCw size={13} className={isLibraryScanning && libraryScan?.mode === 'refresh' ? 'spin' : ''} /> Refresh Library
                </button>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginLeft: '4px' }}>Total: {pagination.totalCount}</div>
              </div>
            </div>

            {/* Filter Bar */}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <input 
                type="text" 
                placeholder="Search filename, artist, album, title..." 
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ 
                  flex: 2,
                  minWidth: '150px',
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  borderRadius: '6px',
                  padding: '8px 12px',
                  color: 'white',
                  fontSize: '0.85rem'
                }}
              />
              <select 
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="form-select"
                style={{ flex: 1 }}
              >
                <option value="ALL">All Status</option>
                <option value="DOWNLOADING">Downloading</option>
                <option value="PENDING">Pending</option>
                <option value="COMPLETED">Completed</option>
                <option value="FAILED">Failed</option>
                <option value="ACTION_NEEDED">Action Needed</option>
                <option value="MISSING">Missing</option>
              </select>
              <select 
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="form-select"
                style={{ flex: 1 }}
              >
                <option value="ALL">All Sources</option>
                <option value="TELEGRAM">Telegram</option>
                <option value="LOCAL">Local</option>
                <option value="FLACAPI">Search</option>
                <option value="LIBRARY">Library</option>
              </select>
            </div>
          </div>
          
          <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
            {!ledgerData ? (
              <p style={{ color: 'var(--text-muted)', padding: '20px' }}>Loading queue...</p>
            ) : ledger.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No ingestion jobs recorded yet.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-main)', zIndex: 1 }}>
                  <tr style={{ color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <th style={{ padding: '12px 8px' }}>Source</th>
                    <th style={{ padding: '12px 8px' }}>Filename</th>
                    <th style={{ padding: '12px 8px' }}>Status</th>
                    <th style={{ padding: '12px 8px' }}>Destination</th>
                    <th style={{ padding: '12px 8px' }}>Added</th>
                    <th style={{ padding: '12px 8px', width: '50px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((job: any) => (
                    <tr key={job.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.02)' }}>
                      <td style={{ padding: '12px 8px' }}>
                        <span style={{ 
                          background: job.source_type === 'TELEGRAM' ? 'rgba(0, 136, 204, 0.2)' : 
                                      job.source_type === 'FLACAPI' ? 'rgba(161, 100, 223, 0.2)' :
                                      job.source_type === 'LIBRARY' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                          color: job.source_type === 'TELEGRAM' ? '#00c3ff' : 
                                 job.source_type === 'FLACAPI' ? '#a164df' :
                                 job.source_type === 'LIBRARY' ? '#34d399' : '#fff',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          fontSize: '0.75rem',
                          fontWeight: 600
                        }}>{job.source_type === 'FLACAPI' ? 'SEARCH' : job.source_type}</span>
                      </td>
                      <td style={{ padding: '12px 8px', maxWidth: '150px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {job.original_filename}
                      </td>
                      <td style={{ padding: '12px 8px' }}><StatusBadge job={job} /></td>
                      <td style={{ padding: '12px 8px', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                        {job.status === 'FAILED' ? <span style={{ color: 'var(--error)' }}>{job.error_reason}</span> : 
                         job.status === 'ACTION_NEEDED' ? (
                           <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                             <span style={{ color: 'var(--primary)' }}>Missing Tags</span>
                             <button 
                               onClick={() => setEditingJob(job.id)} 
                               className="btn-primary" 
                               style={{ padding: '4px 8px', fontSize: '0.75rem', height: 'auto', background: 'var(--primary)', color: 'white', cursor: 'pointer' }}
                             >
                               <Edit2 size={12} /> Edit
                             </button>
                           </div>
                         ) : (
                           <div>
                             <div>{job.final_path || '/staging/...'}</div>
                             {(job.bits_per_sample || job.sample_rate) && (
                               <div style={{ fontSize: '0.7rem', opacity: 0.65, marginTop: '2px' }}>
                                 {job.bits_per_sample ? `${job.bits_per_sample}-bit` : ''}{job.bits_per_sample && job.sample_rate ? ' / ' : ''}{job.sample_rate ? `${(job.sample_rate / 1000).toFixed(1).replace(/\.0$/, '')}kHz` : ''}
                               </div>
                             )}
                           </div>
                         )}
                      </td>
                      <td style={{ padding: '12px 8px', color: 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                        {job.created_at ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                            <span style={{ color: 'var(--text-main)', fontWeight: 500 }}>
                              {new Date(job.created_at + 'Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                            </span>
                            <span style={{ fontSize: '0.7rem', opacity: 0.6 }}>
                              {new Date(job.created_at + 'Z').toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                        ) : 'N/A'}
                      </td>
                      <td style={{ padding: '12px 8px' }}>
                        <button 
                          title="Delete entry & files"
                          onClick={() => setConfirmingDeleteId(job.id)}
                          style={{ background: 'rgba(255,78,78,0.08)', border: '1px solid rgba(255,78,78,0.15)', cursor: 'pointer', padding: '5px', borderRadius: '4px', display: 'flex', alignItems: 'center' }}
                        >
                          <Trash2 size={14} color="var(--error)" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div style={{ 
            marginTop: '16px', 
            paddingTop: '16px', 
            borderTop: '1px solid var(--glass-border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '0.85rem'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ color: 'var(--text-muted)' }}>Show</span>
              <select 
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className="form-select"
                style={{ width: 'auto', padding: '4px 32px 4px 12px', fontSize: '0.85rem' }}
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <span style={{ color: 'var(--text-muted)' }}>per page</span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <button 
                disabled={page === 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
                style={{ 
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  borderRadius: '6px',
                  padding: '6px 12px',
                  color: page === 1 ? 'var(--text-muted)' : 'white',
                  cursor: page === 1 ? 'not-allowed' : 'pointer'
                }}
              >Previous</button>
              
              <span style={{ color: 'var(--text-muted)' }}>Page {pagination.currentPage} of {pagination.totalPages || 1}</span>
              
              <button 
                disabled={page >= pagination.totalPages}
                onClick={() => setPage(p => p + 1)}
                style={{ 
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  borderRadius: '6px',
                  padding: '6px 12px',
                  color: page >= pagination.totalPages ? 'var(--text-muted)' : 'white',
                  cursor: page >= pagination.totalPages ? 'not-allowed' : 'pointer'
                }}
              >Next</button>
            </div>
          </div>
        </div>
      </div>
    </div>
      
      {editingJob && (
        <TagEditorModal 
          jobId={editingJob} 
          onClose={() => setEditingJob(null)} 
          onSaved={() => { mutate(); mutateStats(); }} 
        />
      )}

      {isVerifyModalOpen && globalVerifyJob && (
        <VerificationModal 
          job={globalVerifyJob} 
          onClose={() => {
            setIsVerifyModalOpen(false);
            const hasRemainingChallenge = stats?.activeDownloads
              ? Object.values(stats.activeDownloads).some((j: any) => j.pending_auth && j.pending_auth.length > 0)
              : false;
            if (!hasRemainingChallenge) {
              setGlobalVerifyJob(null);
              localStorage.removeItem('sonargate_verify_job');
            }
          }} 
          onSaved={() => {
            mutate();
            mutateStats();
          }} 
        />
      )}

      {confirmingDeleteId && (() => {
        const job = ledger?.find((j: any) => j.id === confirmingDeleteId);
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }} onClick={() => setConfirmingDeleteId(null)}>
            <div className="glass-panel" style={{ maxWidth: '420px', width: '90%', padding: '28px' }} onClick={e => e.stopPropagation()}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                <div style={{ background: 'rgba(255,78,78,0.15)', padding: '10px', borderRadius: '10px' }}>
                  <Trash2 size={22} color="var(--error)" />
                </div>
                <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Delete Entry</h3>
              </div>
              
              <p style={{ color: 'var(--text-muted)', margin: '0 0 8px 0', fontSize: '0.9rem' }}>
                This will permanently delete the ledger entry and any associated files from staging and library.
              </p>
              {job && (
                <div style={{ background: 'rgba(255,255,255,0.04)', padding: '10px 12px', borderRadius: '6px', marginBottom: '20px', fontSize: '0.85rem' }}>
                  <div style={{ color: 'var(--text-muted)', marginBottom: '4px' }}>File</div>
                  <div style={{ fontWeight: 600 }}>{job.original_filename}</div>
                </div>
              )}

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button 
                  onClick={() => setConfirmingDeleteId(null)}
                  style={{ padding: '8px 20px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.05)', color: 'var(--text-main)', cursor: 'pointer', fontSize: '0.85rem' }}
                >
                  Cancel
                </button>
                <button 
                  onClick={async () => {
                    try {
                      const res = await fetchApi(`/ingest/ledger/${confirmingDeleteId}`, { method: 'DELETE' });
                      toast.success(res.message);
                      mutate();
                      mutateStats();
                    } catch(err: any) {
                      toast.error(err.message || 'Delete failed');
                    } finally {
                      setConfirmingDeleteId(null);
                    }
                  }}
                  style={{ padding: '8px 20px', borderRadius: '8px', border: 'none', background: 'var(--error)', color: 'white', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
}

const TagEditorModal = ({ jobId, onClose, onSaved }: { jobId: string, onClose: () => void, onSaved: () => void }) => {
  const [data, setData] = useState({ artist: '', album: '', title: '', track: '', year: '', genre: '' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchApi(`/ingest/${jobId}/tags`)
      .then(res => {
        setData({ 
          artist: res.artist || '', 
          album: res.album || '', 
          title: res.title || '',
          track: res.track || '',
          year: res.year || '',
          genre: res.genre || ''
        });
        setLoading(false);
      })
      .catch(e => {
        toast.error('Failed to load existing tags');
        onClose();
      });
  }, [jobId]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await fetchApi(`/ingest/${jobId}/tags`, { method: 'PUT', body: JSON.stringify(data) });
      toast.success('Metadata enriched & file re-queued!');
      onSaved();
      onClose();
    } catch(e: any) {
      toast.error(e.message || 'Failed to save tags');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(5, 8, 20, 0.85)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000}}>
      <div className="glass-panel" style={{ width: '550px', display: 'flex', flexDirection: 'column', gap: '24px', padding: '32px', background: 'linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.01) 100%)', boxShadow: '0 24px 64px rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)' }}>
        
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: '16px' }}>
          <div style={{ background: 'linear-gradient(135deg, #00c3ff 0%, #005eff 100%)', padding: '10px', borderRadius: '12px', boxShadow: '0 8px 16px rgba(0, 94, 255, 0.3)' }}>
             <Edit2 size={24} color="white" />
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 600, letterSpacing: '-0.02em' }}>Enrich Metadata</h2>
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>Fill in the missing details to permanently update the FLAC header.</p>
          </div>
        </div>

        {loading ? (
          <div style={{ padding: '40px 0', textAlign: 'center' }}>
             <Clock size={32} color="var(--primary)" style={{ marginBottom: '16px' }} />
             <p style={{ color: 'var(--text-muted)' }}>Scanning native FLAC header...</p>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
            <div style={{ gridColumn: 'span 2' }}>
              <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.85rem', fontWeight: 500, color: '#bcc3d4', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Title</label>
              <input type="text" className="form-input" style={{ fontSize: '1.1rem' }} value={data.title} onChange={e => setData({...data, title: e.target.value})} placeholder="e.g. Bohemian Rhapsody" />
            </div>
            
            <div>
              <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.85rem', fontWeight: 500, color: '#bcc3d4', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Artist</label>
              <input type="text" className="form-input" value={data.artist} onChange={e => setData({...data, artist: e.target.value})} placeholder="e.g. Queen" />
            </div>
            
            <div>
              <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.85rem', fontWeight: 500, color: '#bcc3d4', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Album</label>
              <input type="text" className="form-input" value={data.album} onChange={e => setData({...data, album: e.target.value})} placeholder="e.g. A Night at the Opera" />
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.85rem', fontWeight: 500, color: '#bcc3d4', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Track #</label>
              <input type="number" className="form-input" value={data.track} onChange={e => setData({...data, track: e.target.value})} placeholder="01" />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                 <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.85rem', fontWeight: 500, color: '#bcc3d4', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Year</label>
                 <input type="text" className="form-input" value={data.year} onChange={e => setData({...data, year: e.target.value})} placeholder="1975" />
              </div>
              <div>
                 <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.85rem', fontWeight: 500, color: '#bcc3d4', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Genre</label>
                 <input type="text" className="form-input" value={data.genre} onChange={e => setData({...data, genre: e.target.value})} placeholder="Rock" />
              </div>
            </div>

            <div style={{ gridColumn: 'span 2', display: 'flex', gap: '16px', marginTop: '24px', paddingTop: '24px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
              <button 
                style={{ flex: 1, padding: '14px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.02)', color: '#fff', fontSize: '1rem', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }} 
                onClick={onClose}
              >Cancel</button>
              <button 
                style={{ flex: 2, padding: '14px', borderRadius: '8px', border: 'none', background: 'linear-gradient(135deg, var(--primary) 0%, #005eff 100%)', color: '#fff', fontSize: '1rem', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s', boxShadow: '0 8px 24px rgba(0, 136, 204, 0.4)' }} 
                onClick={handleSave} 
                disabled={saving}
              >{saving ? 'Synthesizing...' : 'Save & Append to Library'}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const VerificationModal = ({ job, onClose, onSaved }: { job: any, onClose: () => void, onSaved: () => void }) => {
  const [callbackUrl, setCallbackUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [verifiedProviders, setVerifiedProviders] = useState<Set<string>>(new Set());

  // Keep snapshot of providers present when the modal opened so verified buttons remain visible while verifying others
  const [allPendingAuths, setAllPendingAuths] = useState<any[]>(() => {
    try {
      return Array.isArray(job.pending_auth)
        ? job.pending_auth
        : typeof job.pending_auth === 'string'
          ? JSON.parse(job.pending_auth)
          : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      const incoming: any[] = Array.isArray(job.pending_auth)
        ? job.pending_auth
        : typeof job.pending_auth === 'string'
          ? JSON.parse(job.pending_auth)
          : [];

      const incomingSet = new Set(incoming.map((a) => String(a?.extension_id || '').toLowerCase()).filter(Boolean));
      const newlyRemoved = allPendingAuths
        .map((item) => String(item?.extension_id || '').toLowerCase())
        .filter((ext) => ext && !incomingSet.has(ext));
      if (newlyRemoved.length > 0) {
        setVerifiedProviders((vp) => {
          const next = new Set(vp);
          newlyRemoved.forEach((ext) => next.add(ext));
          return next;
        });
      }

      if (incoming.length > 0) {
        setAllPendingAuths((prev) => {
          const byExt = new Map<string, any>();
          for (const item of prev) {
            if (item?.extension_id) byExt.set(item.extension_id, item);
          }
          for (const item of incoming) {
            if (item?.extension_id) byExt.set(item.extension_id, item);
          }
          return Array.from(byExt.values());
        });
      }
    } catch {
      // Ignore parse error
    }
  }, [job.pending_auth]);

  // Prevent background scroll
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  const handleVerify = async () => {
    if (!callbackUrl.trim()) {
      toast.error('Please paste the verification callback URL.');
      return;
    }

    setLoading(true);
    try {
      // Submit callback
      const authRes = await fetchApi('/flacapi/auth/callback', {
        method: 'POST',
        body: { url: callbackUrl.trim() }
      });

      if (!authRes.success) {
        throw new Error(authRes.message || 'Callback verification failed.');
      }

      const msgMatch = typeof authRes.message === 'string' ? authRes.message.match(/extension\s+'([^']+)'/i) : null;
      if (msgMatch?.[1]) {
        setVerifiedProviders((prev) => {
          const next = new Set(prev);
          next.add(msgMatch[1].toLowerCase());
          return next;
        });
      }

      toast.success(authRes.message || 'Session verified successfully!');
      setCallbackUrl('');
      onSaved();
    } catch (err: any) {
      toast.error(err.message || 'Verification failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(5, 8, 20, 0.85)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
      <div 
        className="glass-panel" 
        style={{ 
          width: '420px', 
          maxWidth: '95%', 
          maxHeight: '85vh', 
          display: 'flex', 
          flexDirection: 'column', 
          gap: '16px', 
          padding: '24px', 
          background: 'linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.01) 100%)', 
          boxShadow: '0 24px 64px rgba(0,0,0,0.4)', 
          border: '1px solid rgba(255,255,255,0.1)',
          overflow: 'hidden'
        }}
      >
        
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: '12px', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ background: 'linear-gradient(135deg, #a164df 0%, #7625df 100%)', padding: '8px', borderRadius: '10px', boxShadow: '0 4px 10px rgba(118, 37, 223, 0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
               <Activity size={18} color="white" />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600, letterSpacing: '-0.01em' }}>Verify Session</h2>
              <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.8rem' }}>Verification required to continue downloads.</p>
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '1.5rem', padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}>&times;</button>
        </div>

        {/* Track Banner (Static, Outside Scroll view) */}
        <div style={{ background: 'rgba(161, 100, 223, 0.08)', border: '1px solid rgba(161, 100, 223, 0.15)', padding: '10px 12px', borderRadius: '6px', fontSize: '0.85rem', color: '#e9d5ff', lineHeight: 1.4, flexShrink: 0 }}>
          <strong>Track:</strong> {job.original_filename}
        </div>

        {/* Step 1 Instruction & Scrollable Links Container */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minHeight: 0 }}>
          <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#a78bfa', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0 }}>1. Open Verification Link</label>
          <p style={{ margin: '0 0 4px 0', fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.3, flexShrink: 0 }}>
            Solve the CAPTCHA in your browser, then copy the final success callback link.
          </p>
          
          <div style={{ flex: 1, overflowY: 'auto', minHeight: 0, paddingRight: '4px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {allPendingAuths.map((auth: any, index: number) => {
                const extId = String(auth.extension_id || '');
                const providerName = extId.replace('-web', '').toUpperCase() || 'PROVIDER';
                const isVerified = verifiedProviders.has(extId.toLowerCase());
                return (
                  <a 
                    key={extId || index} 
                    href={auth.auth_url || '#'} 
                    target="_blank" 
                    rel="noreferrer" 
                    style={{ textDecoration: 'none' }}
                  >
                    <button 
                      type="button" 
                      className="btn-primary" 
                      style={{ 
                        padding: '6px 12px', 
                        background: isVerified ? 'rgba(16, 185, 129, 0.16)' : 'rgba(161, 100, 223, 0.12)', 
                        border: isVerified ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(161, 100, 223, 0.3)', 
                        color: isVerified ? '#6ee7b7' : '#e9d5ff',
                        fontSize: '0.75rem', 
                        fontWeight: 600,
                        cursor: 'pointer',
                        borderRadius: '4px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '4px',
                        height: 'auto'
                      }}
                    >
                      {isVerified ? `✓ ${providerName}` : providerName}
                    </button>
                  </a>
                );
              })}
            </div>
          </div>
        </div>

        {/* Textbox and Actions (LOCKED static at the bottom, outside the scroll view!) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '14px', flexShrink: 0 }}>
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.75rem', fontWeight: 600, color: '#a78bfa', textTransform: 'uppercase', letterSpacing: '0.05em' }}>2. Paste Callback Link</label>
            <textarea 
              className="form-input" 
              style={{ fontSize: '0.8rem', minHeight: '60px', width: '100%', resize: 'vertical', fontFamily: 'monospace', padding: '8px' }} 
              value={callbackUrl} 
              onChange={e => setCallbackUrl(e.target.value)} 
              placeholder="Paste link starting with mornye://session-grant?... or mornye://callback?..."
              disabled={loading}
            />
          </div>

          <div style={{ display: 'flex', gap: '12px' }}>
            <button 
              style={{ flex: 1, padding: '10px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.02)', color: '#fff', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }} 
              onClick={onClose}
              disabled={loading}
            >
              Done
            </button>
            <button 
              style={{ flex: 1.5, padding: '10px', borderRadius: '6px', border: 'none', background: 'linear-gradient(135deg, #a164df 0%, #7625df 100%)', color: '#fff', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s', boxShadow: '0 4px 12px rgba(118, 37, 223, 0.3)' }} 
              onClick={handleVerify} 
              disabled={loading}
            >
              {loading ? 'Verifying...' : 'Verify Session'}
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
