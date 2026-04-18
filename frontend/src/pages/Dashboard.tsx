import { useState, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { fetchApi } from '../services/api';
import useSWR from 'swr';
import { LogOut, Activity, Settings as SettingsIcon, UploadCloud, FileAudio, CheckCircle, XCircle, Clock } from 'lucide-react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

const fetcher = (url: string) => fetchApi(url);

export default function Dashboard() {
  const { user, logout } = useAuth();
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Poll ledger every 2 seconds
  const { data: ledger, mutate } = useSWR('/ingest/ledger', fetcher, { refreshInterval: 2000 });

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
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  };

  const handleFileSelect = (e: any) => {
    if (e.target.files && e.target.files[0]) {
      handleFileUpload(e.target.files[0]);
    }
  };

  const handleFileUpload = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.flac')) {
      toast.error('Only .flac files are supported currently');
      return;
    }

    setUploading(true);
    const formData = new FormData();
    formData.append('file', file);

    try {
      const resp = await fetchApi('/ingest/local', {
        method: 'POST',
        body: formData
      });
      toast.success(resp.message);
      mutate(); // Immediately refresh ledger SWR cache
    } catch (err: any) {
      toast.error(err.message || 'Upload failed');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = ''; // reset
    }
  };

  // Status Badge Component
  const StatusBadge = ({ status }: { status: string }) => {
    let color = '#8b92a5';
    let Icon = Clock;
    
    if (status === 'COMPLETED') { color = 'var(--success)'; Icon = CheckCircle; }
    if (status === 'FAILED') { color = 'var(--error)'; Icon = XCircle; }
    if (status === 'PENDING') { color = '#ffb34e'; Icon = Clock; }

    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color, fontSize: '0.85rem', fontWeight: 600 }}>
        <Icon size={14} /> {status}
      </span>
    );
  };

  return (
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
        
        <div style={{ display: 'flex', gap: '16px' }}>
          <Link to="/settings" style={{ textDecoration: 'none' }}>
            <button className="btn-primary" style={{ background: 'rgba(255, 255, 255, 0.1)', color: 'var(--text-main)' }}>
              <SettingsIcon size={18} /> Settings
            </button>
          </Link>
          <button onClick={logout} className="btn-primary" style={{ background: 'rgba(255, 78, 78, 0.1)', color: 'var(--error)' }}>
            <LogOut size={18} /> Logout
          </button>
        </div>
      </div>
      
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '32px' }}>
        {/* Local Ingestion Dropzone */}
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
            accept=".flac" 
            style={{ display: 'none' }} 
          />
          <UploadCloud size={48} color={isDragging ? 'var(--primary)' : 'var(--text-muted)'} style={{ marginBottom: '16px' }} />
          <h3 style={{ margin: '0 0 8px 0' }}>{uploading ? 'Uploading...' : 'Upload Local Media'}</h3>
          <p style={{ color: 'var(--text-muted)', textAlign: 'center', fontSize: '0.9rem' }}>
            {uploading ? 'Transferring file to /staging volume...' : 'Drag & drop a .flac file or click to browse'}
          </p>
        </div>

        {/* Live Ledger Activity */}
        <div className="glass-panel" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ paddingBottom: '16px', borderBottom: '1px solid var(--glass-border)', marginBottom: '16px' }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}><FileAudio size={20} /> Real-Time Ingestion Ledger</h3>
          </div>
          
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {!ledger ? (
              <p style={{ color: 'var(--text-muted)' }}>Loading queue...</p>
            ) : ledger.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No ingestion jobs recorded yet.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                <thead>
                  <tr style={{ color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <th style={{ padding: '12px 8px' }}>Source</th>
                    <th style={{ padding: '12px 8px' }}>Filename</th>
                    <th style={{ padding: '12px 8px' }}>Status</th>
                    <th style={{ padding: '12px 8px' }}>Destination</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((job: any) => (
                    <tr key={job.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.02)' }}>
                      <td style={{ padding: '12px 8px' }}>
                        <span style={{ 
                          background: job.source_type === 'TELEGRAM' ? 'rgba(0, 136, 204, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                          color: job.source_type === 'TELEGRAM' ? '#00c3ff' : '#fff',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          fontSize: '0.75rem',
                          fontWeight: 600
                        }}>{job.source_type}</span>
                      </td>
                      <td style={{ padding: '12px 8px', maxWidth: '150px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {job.original_filename}
                      </td>
                      <td style={{ padding: '12px 8px' }}><StatusBadge status={job.status} /></td>
                      <td style={{ padding: '12px 8px', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                        {job.status === 'FAILED' ? <span style={{ color: 'var(--error)' }}>{job.error_reason}</span> : (job.final_path || '/staging/...')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
