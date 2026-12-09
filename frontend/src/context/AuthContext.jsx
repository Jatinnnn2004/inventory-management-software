import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import api from '../api/client';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [config, setConfig] = useState({
    shop_name: 'KRISHNA COLLECTION',
    auto_lock_minutes: 15,
    allow_staff_returns_with_admin_pin: false,
    gst_enabled: true,
    unique_barcode_per_piece: false,
  });
  const [loading, setLoading] = useState(true);
  const idleTimerRef = useRef(null);

  const lockSession = useCallback((reason) => {
    localStorage.removeItem('kc_token');
    setUser(null);
    if (reason) {
      toast(reason, { icon: '🔒' });
    }
  }, []);

  const refreshMe = useCallback(async () => {
    const token = localStorage.getItem('kc_token');
    if (!token) {
      setLoading(false);
      return;
    }
    try {
      const { data } = await api.get('/auth/me');
      setUser(data.user);
      if (data.config) setConfig(data.config);
    } catch {
      localStorage.removeItem('kc_token');
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshMe();
    const handleUnauth = () => lockSession('Session expired. Please sign in again.');
    window.addEventListener('kc:unauthorized', handleUnauth);
    return () => window.removeEventListener('kc:unauthorized', handleUnauth);
  }, [refreshMe, lockSession]);

  // Auto-lock after configurable idle time
  useEffect(() => {
    const minutes = Number(config?.auto_lock_minutes || 0);
    if (!user || minutes <= 0) {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      return;
    }

    const timeoutMs = minutes * 60 * 1000;
    const resetTimer = () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        lockSession(`Locked automatically after ${minutes} min of inactivity`);
      }, timeoutMs);
    };

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [user, config?.auto_lock_minutes, lockSession]);

  const login = async (username, password) => {
    const { data } = await api.post('/auth/login', { username, password });
    localStorage.setItem('kc_token', data.token);
    setUser(data.user);
    if (data.config) setConfig(data.config);
    return data.user;
  };

  const changePassword = async (currentPassword, newPassword) => {
    await api.post('/auth/change-password', { currentPassword, newPassword });
    setUser((prev) => (prev ? { ...prev, must_change_password: false } : prev));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        config,
        setConfig,
        loading,
        login,
        lockSession,
        refreshMe,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
