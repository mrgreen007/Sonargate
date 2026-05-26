import { useState, useEffect } from 'react';
import { fetchApi } from '../services/api';
import { Settings as SettingsIcon, Save, ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

export default function Settings() {
  const [settings, setSettings] = useState({
    output_template: '',
    missing_tag_action: '',
    validation_mode: '',
    flacapi_endpoint: ''
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchApi('/settings')
      .then(data => {
        setSettings(data);
        setLoading(false);
      })
      .catch(err => {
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
      setSettings(resp.settings);
      toast.success('Rules updated active immediately');
    } catch (err: any) {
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
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Configure processing behavior and paths</p>
        </div>
      </div>

      <div className="glass-panel">
        <div className="form-group">
          <label className="form-label">Library Output Path Template</label>
          <input 
            className="form-input" 
            name="output_template" 
            value={settings.output_template || ''} 
            onChange={handleChange} 
            placeholder="/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac"
          />
          <small style={{ color: 'var(--text-muted)' }}>Available variables: {'{{artist}}'}, {'{{album}}'}, {'{{title}}'}, {'{{track}}'}</small>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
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
          <small style={{ color: 'var(--text-muted)' }}>Choose 'Hold' to use the built-in Tag Editor for files with missing metadata.</small>
        </div>

        <div className="form-group" style={{ marginTop: '24px' }}>
          <label className="form-label">Audio Validation Rigor</label>
          <select 
            className="form-select" 
            name="validation_mode" 
            value={settings.validation_mode || ''} 
            onChange={handleChange}
          >
            <option value="strict">Strict (Reject corrupt/fake FLAC)</option>
            <option value="lenient">Lenient (Allow if readable)</option>
          </select>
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
