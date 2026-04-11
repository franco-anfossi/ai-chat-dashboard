import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { UserDTO } from '@ai-chat/shared';
import { ApiError, api, setAuthToken, setUnauthorizedHandler } from './api';

export type AuthStatus = 'loading' | 'unauthed' | 'authed' | 'error';

const TOKEN_KEY = 'ai-chat.token';

interface AuthContextValue {
  status: AuthStatus;
  user: UserDTO | null;
  token: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  retryBootstrap: () => void;
  handleUnauthorized: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<UserDTO | null>(null);
  const [token, setTokenState] = useState<string | null>(null);

  const applyToken = useCallback((next: string | null) => {
    setTokenState(next);
    setAuthToken(next);
    if (next) {
      localStorage.setItem(TOKEN_KEY, next);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  }, []);

  const clearAuth = useCallback(() => {
    applyToken(null);
    setUser(null);
    setStatus('unauthed');
  }, [applyToken]);

  const handleUnauthorized = useCallback(() => {
    clearAuth();
  }, [clearAuth]);

  const runBootstrap = useCallback(async (existingToken: string, isCancelled: () => boolean) => {
    setStatus('loading');
    setAuthToken(existingToken);
    try {
      const res = await api.me();
      if (isCancelled()) return;
      setUser(res.user);
      setTokenState(existingToken);
      setStatus('authed');
    } catch (err) {
      if (isCancelled()) return;
      if (err instanceof ApiError && err.status === 401) {
        applyToken(null);
        setUser(null);
        setStatus('unauthed');
      } else {
        setStatus('error');
      }
    }
  }, [applyToken]);

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  useEffect(() => {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (!stored) {
      setStatus('unauthed');
      return;
    }
    let cancelled = false;
    void runBootstrap(stored, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [runBootstrap]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === TOKEN_KEY && e.newValue === null) {
        clearAuth();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clearAuth]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login({ email, password });
    applyToken(res.token);
    setUser(res.user);
    setStatus('authed');
  }, [applyToken]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Stateless logout; ignore network errors.
    }
    applyToken(null);
    setUser(null);
    setStatus('unauthed');
  }, [applyToken]);

  const retryBootstrap = useCallback(() => {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (stored) void runBootstrap(stored, () => false);
    else setStatus('unauthed');
  }, [runBootstrap]);

  const value: AuthContextValue = {
    status,
    user,
    token,
    login,
    logout,
    retryBootstrap,
    handleUnauthorized,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
