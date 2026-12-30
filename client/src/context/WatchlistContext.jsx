import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { STORAGE_KEYS } from '../lib/constants';
import { readJson, writeJson } from '../lib/storage';
import { addServerWatchlist, getServerWatchlist, removeServerWatchlist } from '../lib/api';
import { useAuth } from './AuthContext';

const WatchlistContext = createContext(null);
const load = () => readJson(STORAGE_KEYS.watchlist, [], (v) => Array.isArray(v)).filter((id) => typeof id === 'string');

export function WatchlistProvider({ children }) {
  const [ids, setIds] = useState(load);
  const { user } = useAuth();
  const userId = user?.id;

  // Signed in: merge this device's list with the account's list (nothing is lost), then keep the account in sync.
  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    getServerWatchlist()
      .then(({ items }) => {
        if (cancelled) return;
        const remote = items.map((i) => i.id);
        setIds((local) => {
          for (const id of local) if (!remote.includes(id)) addServerWatchlist(id).catch(() => {});
          return [...new Set([...local, ...remote])];
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    writeJson(STORAGE_KEYS.watchlist, ids);
  }, [ids]);
  useEffect(() => {
    const onStorage = (e) => e.key === STORAGE_KEYS.watchlist && setIds(load());
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const has = useCallback((id) => ids.includes(id), [ids]);
  const toggle = useCallback(
    (id) => {
      const adding = !ids.includes(id);
      if (userId) (adding ? addServerWatchlist(id) : removeServerWatchlist(id)).catch(() => {});
      setIds((cur) => (adding ? [id, ...cur.filter((x) => x !== id)] : cur.filter((x) => x !== id)));
    },
    [ids, userId],
  );
  const remove = useCallback(
    (id) => {
      if (userId) removeServerWatchlist(id).catch(() => {});
      setIds((cur) => cur.filter((x) => x !== id));
    },
    [userId],
  );
  const clear = useCallback(() => {
    if (userId) for (const id of ids) removeServerWatchlist(id).catch(() => {});
    setIds([]);
  }, [ids, userId]);

  const value = useMemo(() => ({ ids, has, toggle, remove, clear, count: ids.length }), [ids, has, toggle, remove, clear]);
  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}

export function useWatchlist() {
  const ctx = useContext(WatchlistContext);
  if (!ctx) throw new Error('useWatchlist must be used inside WatchlistProvider');
  return ctx;
}
