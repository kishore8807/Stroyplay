import { createContext, useContext } from 'react'

export const ContinueWatchingContext = createContext(null)

export function useContinueWatching() {
  const context = useContext(ContinueWatchingContext)
  if (!context) throw new Error('useContinueWatching must be used inside ContinueWatchingProvider')
  return context
}