import { useCallback, useEffect, useMemo, useState } from 'react'
import { WatchlistContext } from '../context/WatchlistProvider'

const STORAGE_KEY = 'storyplay.watchlist'

function readStored() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export default function WatchlistProvider({ children }) {
  const [ids, setIds] = useState(readStored)

  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids)) } catch {}
  }, [ids])

  useEffect(() => {
    const onStorage = (event) => { if (event.key === STORAGE_KEY) setIds(readStored()) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const has = useCallback((id) => ids.includes(id), [ids])
  const toggle = useCallback((id) => {
    setIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [id, ...current])
  }, [])
  const remove = useCallback((id) => setIds((current) => current.filter((item) => item !== id)), [])
  const clear = useCallback(() => setIds([]), [])

  const value = useMemo(() => ({ ids, has, toggle, remove, clear, count: ids.length }), [ids, has, toggle, remove, clear])

  return (<WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>)
}