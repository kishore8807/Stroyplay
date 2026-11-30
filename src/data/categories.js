export const LANGUAGE_LINKS = [
  { to: '/language/Tamil', label: 'Tamil' },
  { to: '/language/Telugu', label: 'Telugu' },
  { to: '/language/Malayalam', label: 'Malayalam' },
  { to: '/language/Hindi', label: 'Hindi' },
  { to: '/language/English', label: 'English' },
]

export const NAV_LINKS = [
  { to: '/movies', label: 'Movies', end: false },
  { to: '/series', label: 'Web Series', end: false },
  { to: '/watchlist', label: 'My Watchlist', end: true },
]

export const genres = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Thriller', 'Sci-Fi',
  'Horror', 'Romance', 'Documentary', 'Family', 'Animation', 'Crime',
]

export function buildHomeRows() {
  return [
    { id: 'trending', title: 'Trending Now', trending: true },
    { id: 'latest', title: 'Latest Movies', trending: false },
    { id: 'popular', title: 'Popular Movies', trending: false },
    { id: 'top-rated', title: 'Top Rated Movies', trending: false },
    { id: 'tamil', title: 'Tamil Movies', languages: ['Tamil'] },
    { id: 'telugu', title: 'Telugu Movies', languages: ['Telugu'] },
    { id: 'malayalam', title: 'Malayalam Movies', languages: ['Malayalam'] },
    { id: 'hindi', title: 'Hindi Movies', languages: ['Hindi'] },
    { id: 'english', title: 'English Movies', languages: ['English'] },
    { id: 'series', title: 'Popular Web Series', type: 'series' },
    { id: 'recently-added', title: 'Recently Added', trending: false },
    { id: 'continue-watching', title: 'Continue Watching' },
    { id: 'recommended', title: 'Recommended For You' },
  ]
}