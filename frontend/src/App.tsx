import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import Setup from './pages/Setup';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Settings from './pages/Settings';

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return children;
};

const PublicRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, firstRun } = useAuth();
  if (firstRun) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to="/" replace />;
  return children;
};

const SetupRoute = ({ children }: { children: React.ReactNode }) => {
  const { firstRun } = useAuth();
  if (!firstRun) return <Navigate to="/login" replace />;
  return children;
};

export default function App() {
  const { loading } = useAuth();

  if (loading) {
    return (
      <div className="centered-page">
        <p style={{ color: 'var(--text-muted)' }}>Loading Sonargate...</p>
      </div>
    );
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route 
          path="/setup" 
          element={
            <SetupRoute>
              <Setup />
            </SetupRoute>
          } 
        />
        <Route 
          path="/login" 
          element={
            <PublicRoute>
              <Login />
            </PublicRoute>
          } 
        />
        <Route 
          path="/" 
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          } 
        />
        <Route 
          path="/settings" 
          element={
            <ProtectedRoute>
              <Settings />
            </ProtectedRoute>
          } 
        />
        {/* Catch all */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
