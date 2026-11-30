import { useCallback, useEffect, useMemo, useState } from 'react'
import { ContinueWatchingContext } from '../context/ContinueWatchingProvider'

const STORAGE_KEY = 'storyplay.progress'
const COMPLETE_AT = 0.92
const MIN_SECONDS = 5

function readStored() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export default function ContinueWatchingProvider({ children }) {
  const [progress, setProgress] = useState(readStored)

  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(progress)) } catch {}
  }, [progress])

  useEffect(() => {
    const onStorage = (event) => { if (event.key === STORAGE_KEY) setProgress(readStored()) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const saveProgress = useCallback((id, seconds, duration) => {
    if (!duration || !Number.isFinite(seconds)) return
    const ratio = seconds / duration
    setProgress((current) => {
      if (ratio >= COMPLETE_AT) {
        if (!current[id]) return current
        const next = { ...current }
        delete next[id]
        return next
      }
      if (seconds < MIN_SECONDS) return current
      return { ...current, [id]: { seconds, duration, updatedAt: Date.now() } }
    })
  }, [])

  const remove = useCallback((id) => {
    setProgress((current) => { if (!current[id]) return current; const next = { ...current }; delete next[id]; return next })
  }, [])

  const clear = useCallback(() => setProgress({}), [])

  const entries = useMemo(() => Object.entries(progress).map(([id, value]) => ({ id, ...value })).sort((a, b) => b.updatedAt - a.updatedAt), [progress])

  const getProgress = useCallback((id) => {
    const entry = progress[id]
    if (!entry || !entry.duration) return 0
    return Math.min(1, Math.max(0, entry.seconds / entry.duration))
  }, [progress])

  const value = useMemo(() => ({ progress, entries, saveProgress, remove, clear, getProgress }), [progress, entries, saveProgress, remove, clear, getProgress])

  return (<ContinueWatchingContext.Provider value={value}>{children}</ContinueWatchingContext.Provider>)
}