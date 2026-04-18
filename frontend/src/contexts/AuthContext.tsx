import React from 'react';
import { createContext, useContext, useState, useEffect } from 'react';
import { fetchApi } from '../services/api';

const AuthContext = createContext<any>(null);

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [firstRun, setFirstRun] = useState(false);

  const checkStatus = async () => {
    try {
      const { firstRun } = await fetchApi('/auth/status');
      setFirstRun(firstRun);
      
      if (!firstRun) {
        try {
          const { user } = await fetchApi('/auth/me');
          setUser(user);
        } catch (authErr: any) {
          // Not logged in, that's fine
          setUser(null);
        }
      }
    } catch (err: any) {
      console.error('Failed to load system status', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    checkStatus();
  }, []);

  const login = async (username: string, password: string) => {
    const data = await fetchApi('/auth/login', {
      method: 'POST',
      body: { username, password }
    });
    setUser(data.user);
    return data;
  };

  const logout = async () => {
    await fetchApi('/auth/logout', { method: 'POST' });
    setUser(null);
  };

  const completeSetup = async (username: string, password: string) => {
    await fetchApi('/auth/setup', {
      method: 'POST',
      body: { username, password }
    });
    setFirstRun(false);
    return login(username, password);
  };

  return (
    <AuthContext.Provider value={{ user, firstRun, loading, login, logout, completeSetup }}>
      {!loading && children}
    </AuthContext.Provider>
  );
};
