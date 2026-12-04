import { useState, useEffect } from 'react';
import { fetchApi } from '../services/api';
import { Settings as SettingsIcon, Save, ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

export default function Settings() {
  const [settings, setSettings] = useState({
    missing_tag_action: 'manual',
    validation_mode: 'strict',
    flacapi_endpoint: '',
    auto_enrich_metadata: 'true',
    auto_cover_art: 'true',
    acoustid_api_key: ''
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchApi('/settings')
      .then(data => {
        setSettings(prev => ({ ...prev, ...data }));
        setLoading(false);
      })
      .catch(_err => {
        toast.error('Failed to load settings');
        setLoading(false);
      });
  }, []);

  const handleChange = (e: any) => {
    setSettings(prev => ({ ...prev, [e.target.name]: e.target.value }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const resp = await fetchApi('/settings', {
        method: 'POST',
        body: settings
      });
      setSettings(prev => ({ ...prev, ...resp.settings }));
      toast.success('Rules updated active immediately');
    } catch (_err: any) {
      toast.error('Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="centered-page"><p>Loading Preferences...</p></div>;

  return (
    <div style={{ padding: '40px', maxWidth: '800px', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '32px' }}>
        <Link to="/" style={{ color: 'var(--text-main)', textDecoration: 'none' }}>
          <div className="glass-panel" style={{ padding: '12px', display: 'flex', transition: 'all 0.2s' }}>
            <ArrowLeft size={20} />
          </div>
        </Link>
        <div style={{ background: 'var(--primary)', padding: '12px', borderRadius: '12px' }}>
          <SettingsIcon size={24} color="white" />
        </div>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.5rem' }}>System Rules</h2>
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Configure processing behavior and metadata enrichment</p>
        </div>
      </div>

      <div className="glass-panel">
        <div style={{ padding: '12px 16px', borderRadius: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', marginBottom: '24px' }}>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Library Folder Structure (Standardized)</div>
          <code style={{ fontSize: '0.85rem', color: 'var(--text-main)' }}>/library/{'{Artist}'}/{'{Album}'}/{'{Track}'} - {'{Title}'}.flac</code>
        </div>

        <div className="form-group">
          <label className="form-label">Missing Metadata Action</label>
          <select
            className="form-select"
            name="missing_tag_action"
            value={settings.missing_tag_action || 'manual'}
            onChange={handleChange}
          >
            <option value="manual">Hold for Manual Tagging (Recommended)</option>
            <option value="quarantine">Quarantine to /library/Unknown</option>
            <option value="reject">Reject & Delete</option>
            <option value="use_filename">Attempt Extract from Filename</option>
          </select>
          <small style={{ color: 'var(--text-muted)' }}>Applies when online metadata services cannot confidently resolve missing Artist, Album, or Title tags.</small>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
          <label className="form-label">Audio Validation Rigor</label>
          <select
            className="form-select"
            name="validation_mode"
            value={settings.validation_mode || 'strict'}
            onChange={handleChange}
          >
            <option value="strict">Strict (Reject corrupt/fake FLAC)</option>
            <option value="lenient">Lenient (Allow if readable)</option>
          </select>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
          <label className="form-label">Online Metadata Enrichment (MusicBrainz)</label>
          <select
            className="form-select"
            name="auto_enrich_metadata"
            value={settings.auto_enrich_metadata || 'true'}
            onChange={handleChange}
          >
            <option value="true">Enabled (Auto-fill missing tags via MusicBrainz)</option>
            <option value="false">Disabled (Local tags only)</option>
          </select>
          <small style={{ color: 'var(--text-muted)' }}>Automatically resolves missing tags using ISRC or recording + duration matching before flagging for manual edit.</small>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
          <label className="form-label">Missing Cover Art Download (Cover Art Archive)</label>
          <select
            className="form-select"
            name="auto_cover_art"
            value={settings.auto_cover_art || 'true'}
            onChange={handleChange}
          >
            <option value="true">Enabled (Embed front cover when missing)</option>
            <option value="false">Disabled</option>
          </select>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
          <label className="form-label">AcoustID API Key (Optional)</label>
          <input
            className="form-input"
            type="password"
            name="acoustid_api_key"
            value={settings.acoustid_api_key || ''}
            onChange={handleChange}
            placeholder="Optional key for fingerprinting completely untagged files"
          />
          <small style={{ color: 'var(--text-muted)' }}>Enables audio fingerprinting via fpcalc for tracks with blank tags and generic filenames.</small>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
          <label className="form-label">Flacapi Service URL</label>
          <input
            className="form-input"
            name="flacapi_endpoint"
            value={settings.flacapi_endpoint || ''}
            onChange={handleChange}
            placeholder="http://localhost:8082"
          />
          <small style={{ color: 'var(--text-muted)' }}>Configure this to enable direct FLAC search and downloads from the Dashboard.</small>
        </div>

        <div style={{ marginTop: '32px', display: 'flex', justifyContent: 'flex-end' }}>
          <button className="btn-primary" onClick={handleSave} disabled={saving}>
            <Save size={18} /> {saving ? 'Saving...' : 'Save Rules'}
          </button>
        </div>
      </div>
    </div>
  );
}
