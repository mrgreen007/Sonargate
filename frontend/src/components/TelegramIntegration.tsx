import { useState, useEffect } from 'react';
import { fetchApi } from '../services/api';
import toast from 'react-hot-toast';
import { Send, CheckCircle, ShieldAlert, Plus, Trash2, Edit3, Check, X, DownloadCloud } from 'lucide-react';

export default function TelegramIntegration() {
  const [status, setStatus] = useState<any>({ active: false, api_id: '', active_channels: '[]' });
  const [loading, setLoading] = useState(true);
  
  // Step Management: 0 = Info, 1 = Config, 2 = OTP, 3 = Whitelist
  const [step, setStep] = useState(0);
  
  const [apiId, setApiId] = useState('');
  const [apiHash, setApiHash] = useState('');
  const [phone, setPhone] = useState('');
  
  const [phoneCodeHash, setPhoneCodeHash] = useState('');
  const [otp, setOtp] = useState('');
  
  const [channelInput, setChannelInput] = useState('');
  const [limitInput, setLimitInput] = useState('');

  const [editingLimitId, setEditingLimitId] = useState<string | null>(null);
  const [editingLimitValue, setEditingLimitValue] = useState('');

  const loadStatus = async () => {
    try {
      const res = await fetchApi('/telegram/status');
      setStatus(res);
      setApiId(res.api_id || '');
      if (res.active) {
        setStep(3); // Go straight to whitelist manager
      }
    } catch(err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  // Auto-refresh channel card progress during background syncs
  useEffect(() => {
    if (!status.active) return;
    const interval = setInterval(() => {
      fetchApi('/telegram/status').then(res => {
        setStatus(res);
      }).catch(() => {});
    }, 5000);
    return () => clearInterval(interval);
  }, [status.active]);

  const handleSendCode = async () => {
    try {
      setLoading(true);
      const res = await fetchApi('/telegram/send-code', {
        method: 'POST',
        body: JSON.stringify({ phone, apiId, apiHash })
      });
      setPhoneCodeHash(res.phoneCodeHash);
      toast.success("SMS Code sent via Telegram!");
      setStep(2);
    } catch(err: any) {
      toast.error(err.message || "Failed to send code");
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async () => {
    try {
      setLoading(true);
      await fetchApi('/telegram/verify-code', {
        method: 'POST',
        body: JSON.stringify({ phone, phoneCodeHash, code: otp, apiId, apiHash })
      });
      toast.success("Successfully Authenticated!");
      await loadStatus();
    } catch(err: any) {
      toast.error(err.message || "Failed to verify code");
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateLimit = async (channelId: string, newLimit: string) => {
    try {
      setLoading(true);
      const res = await fetchApi('/telegram/channels', {
         method: 'POST',
         body: JSON.stringify({ action: 'update_limit', channelIdentifier: channelId, limit: newLimit })
      });
      toast.success(res.message);
      setStatus({ ...status, active_channels: JSON.stringify(res.channels) });
    } catch(err: any) {
      toast.error(err.message || "Failed to update quota");
    } finally {
      setLoading(false);
    }
  };

  const handleSyncHistory = async (channelId: string) => {
    try {
      setLoading(true);
      const res = await fetchApi('/telegram/channels', {
         method: 'POST',
         body: JSON.stringify({ action: 'sync_history', channelIdentifier: channelId })
      });
      toast.success(res.message);
    } catch(err: any) {
      toast.error(err.message || "Failed to trigger historical sync.");
    } finally {
      setLoading(false);
    }
  };

  const handeAddChannel = async () => {
    if (!channelInput) return;
    try {
      setLoading(true);
      const res = await fetchApi('/telegram/channels', {
         method: 'POST',
         body: JSON.stringify({ action: 'add', channelIdentifier: channelInput, limit: limitInput })
      });
      toast.success(res.message);
      setStatus({ ...status, active_channels: JSON.stringify(res.channels) });
      setChannelInput('');
      setLimitInput('');
    } catch(err: any) {
      toast.error(err.message || "Failed to add channel");
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveChannel = async (channelId: string) => {
    try {
      setLoading(true);
      const res = await fetchApi('/telegram/channels', {
         method: 'POST',
         body: JSON.stringify({ action: 'remove', channelIdentifier: channelId })
      });
      toast.success(res.message);
      setStatus({ ...status, active_channels: JSON.stringify(res.channels) });
    } catch (err: any) {
      toast.error(err.message || "Failed to remove channel");
    } finally {
      setLoading(false);
    }
  };

  if (loading && step === 0 && !status.active) return <div className="glass-panel">Loading...</div>;

  const channelsList = JSON.parse(status.active_channels || '[]');

  return (
    <div className="glass-panel" style={{ marginTop: '24px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '24px' }}>
         <div style={{ background: status.active ? 'rgba(78, 255, 142, 0.1)' : 'rgba(78, 142, 255, 0.1)', padding: '12px', borderRadius: '12px' }}>
            <Send size={24} color={status.active ? "var(--success)" : "var(--primary)"} />
         </div>
         <div>
           <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 600 }}>Telegram Interceptor</h2>
           <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
             {status.active ? 'Active & Listening' : 'Connect to MTProto'}
           </p>
         </div>
      </div>

      {!status.active && step === 0 && (
        <div>
          <p style={{ color: 'var(--text-muted)', marginBottom: '16px', lineHeight: '1.5' }}>
            To bypass bot limitations, Sonargate acts as a custom Telegram Client. 
            You must supply your developer API Credentials from <strong>my.telegram.org</strong>.
          </p>
          <button className="btn-primary" onClick={() => setStep(1)}>Begin Setup</button>
        </div>
      )}

      {!status.active && step === 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
           <div>
             <label className="form-label">API_ID</label>
             <input className="form-input" value={apiId} onChange={e => setApiId(e.target.value)} placeholder="e.g. 123456" />
           </div>
           <div>
             <label className="form-label">API_HASH</label>
             <input className="form-input" value={apiHash} onChange={e => setApiHash(e.target.value)} placeholder="e.g. 0123456789abcdef" />
           </div>
           <div>
             <label className="form-label">Phone Number</label>
             <input className="form-input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+1234567890" />
           </div>
           <button className="btn-primary" onClick={handleSendCode} disabled={loading}>{loading ? 'Connecting...' : 'Request Code'}</button>
        </div>
      )}

      {!status.active && step === 2 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
           <div style={{ border: '1px solid rgba(255,255,255,0.1)', padding: '16px', borderRadius: '8px', background: 'rgba(0,0,0,0.2)' }}>
              <ShieldAlert color="var(--accent)" size={24} style={{ marginBottom: '8px' }} />
              <p style={{ margin: 0, fontSize: '0.9rem' }}>A login code was just sent to your Telegram App. Enter it carefully below.</p>
           </div>
           <div>
             <label className="form-label">OTP Code</label>
             <input className="form-input" value={otp} onChange={e => setOtp(e.target.value)} placeholder="12345" />
           </div>
           <button className="btn-primary" onClick={handleVerify} disabled={loading}>{loading ? 'Verifying...' : 'Authenticate Connection'}</button>
        </div>
      )}

      {status.active && step === 3 && (
        <div>
           <div style={{ padding: '16px', background: 'rgba(0,0,0,0.2)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)', marginBottom: '24px' }}>
              <h3 style={{ margin: '0 0 12px 0', fontSize: '1rem', color: 'var(--text-muted)' }}>Whitelisted Channels ({channelsList.length})</h3>
              
              {channelsList.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.9rem', color: 'rgba(255,255,255,0.3)', fontStyle: 'italic' }}>No channels configured...</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {channelsList.map((ch: any) => {
                    const pct = ch.limit > 0 ? Math.min(100, Math.round((ch.completedCount / ch.limit) * 100)) : 0;
                    return (
                    <div key={ch.channelId} style={{ background: 'rgba(255,255,255,0.04)', padding: '16px', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.06)' }}>
                       {/* Row 1: Name */}
                       <div style={{ fontWeight: 600, fontSize: '1rem', marginBottom: '4px' }}>{ch.title}</div>
                       {/* Row 2: Handle + ID */}
                       <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '12px' }}>
                         {ch.title !== ch.channelId ? `ID: ${ch.channelId}` : ''}
                       </div>

                       {/* Row 3: Progress bar + Limit */}
                       {ch.limit > 0 ? (
                         <div style={{ marginBottom: '12px' }}>
                           <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                             <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Quota</span>
                             <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                               {editingLimitId === ch.channelId ? (
                                 <>
                                   <input type="number" className="form-input" style={{ width: '55px', padding: '2px 6px', textAlign: 'center', fontSize: '0.8rem' }} value={editingLimitValue} onChange={e => setEditingLimitValue(e.target.value)} />
                                   <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }} onClick={() => { handleUpdateLimit(ch.channelId, editingLimitValue); setEditingLimitId(null); }}><Check size={14} color="var(--success)" /></button>
                                   <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }} onClick={() => setEditingLimitId(null)}><X size={14} color="var(--text-muted)" /></button>
                                 </>
                               ) : (
                                 <>
                                   <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>{ch.completedCount ?? 0}/{ch.limit}</span>
                                   <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }} onClick={() => { setEditingLimitValue(ch.limit?.toString() || ''); setEditingLimitId(ch.channelId); }}><Edit3 size={13} color="var(--primary)" /></button>
                                 </>
                               )}
                             </div>
                           </div>
                           <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.08)', borderRadius: '3px', overflow: 'hidden' }}>
                             <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? 'var(--success)' : 'var(--accent)', borderRadius: '3px', transition: 'width 0.5s ease' }} />
                           </div>
                         </div>
                       ) : (
                         <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                           <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Quota</span>
                           <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                             {editingLimitId === ch.channelId ? (
                               <>
                                 <input type="number" className="form-input" style={{ width: '55px', padding: '2px 6px', textAlign: 'center', fontSize: '0.8rem' }} value={editingLimitValue} onChange={e => setEditingLimitValue(e.target.value)} />
                                 <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }} onClick={() => { handleUpdateLimit(ch.channelId, editingLimitValue); setEditingLimitId(null); }}><Check size={14} color="var(--success)" /></button>
                                 <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }} onClick={() => setEditingLimitId(null)}><X size={14} color="var(--text-muted)" /></button>
                               </>
                             ) : (
                               <>
                                 <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>∞</span>
                                 <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }} onClick={() => { setEditingLimitValue(''); setEditingLimitId(ch.channelId); }}><Edit3 size={13} color="var(--primary)" /></button>
                               </>
                             )}
                           </div>
                         </div>
                       )}

                       {/* Row 4: Action buttons */}
                       <div style={{ display: 'flex', gap: '8px' }}>
                         <button onClick={() => handleSyncHistory(ch.channelId)} disabled={loading} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '8px 12px', borderRadius: '6px', border: '1px solid rgba(78,142,255,0.2)', background: 'rgba(78,142,255,0.08)', color: 'var(--primary)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 500 }}>
                           <DownloadCloud size={14} /> Sync History
                         </button>
                         <button onClick={() => handleRemoveChannel(ch.channelId)} style={{ padding: '8px 12px', borderRadius: '6px', border: '1px solid rgba(255,78,78,0.2)', background: 'rgba(255,78,78,0.08)', color: 'var(--error)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '6px' }}>
                           <Trash2 size={14} /> Remove
                         </button>
                       </div>
                    </div>
                    );
                  })}
                </div>
              )}
           </div>

           <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', background: 'rgba(255,255,255,0.02)', padding: '16px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)' }}>
             <div>
               <label className="form-label" style={{ display: 'block', marginBottom: '8px' }}>Add Allowed Source</label>
               <input 
                 className="form-input" 
                 style={{ width: '100%' }} 
                 value={channelInput} 
                 onChange={e => setChannelInput(e.target.value)} 
                 placeholder="e.g. @AudiophileDrops" 
               />
             </div>
             <div>
               <label className="form-label" style={{ display: 'block', marginBottom: '8px' }}>Max Limit (Leave blank for Unlimited)</label>
               <input 
                 type="number" 
                 className="form-input" 
                 style={{ width: '100%' }} 
                 value={limitInput} 
                 min="0" 
                 onChange={e => setLimitInput(e.target.value)} 
                 placeholder="∞" 
               />
             </div>
             <button 
               className="btn-primary" 
               style={{ width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', marginTop: '8px' }} 
               onClick={handeAddChannel} 
               disabled={loading || !channelInput}
             >
               {loading ? 'Verifying...' : <><Plus size={18} /> Validate & Add Channel</>}
             </button>
           </div>
        </div>
      )}
    </div>
  );
}
