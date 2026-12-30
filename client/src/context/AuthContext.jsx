import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as api from '../lib/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  // 'loading' while a stored token is being checked; 'off' when the server has no accounts (offline mode).
  const [ready, setReady] = useState(!api.getToken());

  useEffect(() => {
    if (!api.getToken()) return undefined;
    const ctl = new AbortController();
    api
      .getMe({ signal: ctl.signal })
      .then((r) => setUser(r.user))
      .catch((e) => {
        if (e.name !== 'AbortError' && [401, 404].includes(e.status)) api.setToken(null);
      })
      .finally(() => !ctl.signal.aborted && setReady(true));
    return () => ctl.abort();
  }, []);

  const finish = useCallback((res) => {
    api.setToken(res.token);
    setUser(res.user);
    return res.user;
  }, []);
  const signIn = useCallback((email, password) => api.login(email, password).then(finish), [finish]);
  const signUp = useCallback((email, password, name) => api.register(email, password, name).then(finish), [finish]);
  const signOut = useCallback(() => {
    api.setToken(null);
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, ready, isAdmin: user?.role === 'admin', signIn, signUp, signOut, setUser }), [user, ready, signIn, signUp, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
