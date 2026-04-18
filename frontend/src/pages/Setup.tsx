import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { Shield } from 'lucide-react';
import toast from 'react-hot-toast';

export default function Setup() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const { completeSetup } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e: any) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    if (password.length < 6) {
      toast.error('Password must be at least 6 characters');
      return;
    }
    
    setIsSubmitting(true);
    try {
      await completeSetup(username, password);
      toast.success('Sonargate initialized successfully!');
      navigate('/');
    } catch (err: any) {
      toast.error(err.message || 'Setup failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="centered-page">
      <div className="glass-panel auth-card">
        <div className="auth-header">
          <Shield size={48} color="var(--primary)" style={{ margin: '0 auto 16px' }} />
          <h1>Initialize Sonargate</h1>
          <p>Welcome! Since this is the very first boot, you must securely bind the Master Administrator account below.</p>
        </div>
        
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label">Admin Username</label>
            <input 
              className="form-input"
              type="text" 
              required
              placeholder="e.g. admin"
              value={username}
              onChange={(e: any) => setUsername(e.target.value)}
            />
          </div>
          
          <div className="form-group">
            <label className="form-label">Secure Password</label>
            <input 
              className="form-input"
              type="password"
              required
              placeholder="••••••••"
              value={password}
              onChange={(e: any) => setPassword(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Confirm Password</label>
            <input 
              className="form-input"
              type="password"
              required
              placeholder="••••••••"
              value={confirmPassword}
              onChange={(e: any) => setConfirmPassword(e.target.value)}
            />
          </div>

          <button 
            type="submit" 
            className="btn-primary" 
            style={{ width: '100%', marginTop: '16px' }}
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Initializing...' : 'Initialize System'}
          </button>
        </form>
      </div>
    </div>
  );
}
