import { lazy, Suspense } from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
import Footer from './components/Footer'
import LoadingSkeleton from './components/LoadingSkeleton'
import Navbar from './components/Navbar'
import { UiProvider } from './context/UiProvider'
import ContinueWatchingProvider from './context/ContinueWatchingProvider'
import WatchlistProvider from './context/WatchlistProvider'

const Movies = lazy(() => import('./pages/Movies'))
const Series = lazy(() => import('./pages/Series'))

export default function App() {
  return (
    <BrowserRouter>
      <WatchlistProvider>
        <ContinueWatchingProvider>
          <UiProvider>
            <Navbar />

            <Suspense fallback={<LoadingSkeleton />}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/movies" element={<Movies />} />
                <Route path="/series" element={<Series />} />
                <Route path="/watchlist" element={<Watchlist />} />
                <Route path="/search" element={<SearchResults />} />
                <Route path="/movie/:id" element={<MovieDetails />} />
                <Route path="/language/:lang" element={<LanguagePage />} />
                <Route path="/about" element={<InfoPage />} />
                <Route path="/contact" element={<InfoPage />} />
                <Route path="/privacy" element={<InfoPage />} />
                <Route path="/terms" element={<InfoPage />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </UiProvider>
        </ContinueWatchingProvider>
      </WatchlistProvider>
      <Footer />
    </BrowserRouter>
  )
}