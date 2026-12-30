export class ApiError extends Error {
  constructor(message, code = 'API_ERROR', status = 500) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

const TOKEN_KEY = 'storyplay.token';
export const getToken = () => {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};
export const setToken = (token) => {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked */
  }
};

async function request(url, { signal, method = 'GET', body, form } = {}) {
  let res;
  const token = getToken();
  try {
    res = await fetch(url, {
      method,
      signal,
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Unable to reach the StoryPlay API server. Make sure the backend is running.', 'NETWORK_ERROR', 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) throw new ApiError(data?.error?.message || `Request failed with status ${res.status}`, data?.error?.code || 'API_ERROR', res.status);
  return data;
}

const qs = (params) => new URLSearchParams(params).toString();

export const getHome = ({ refresh = false, signal } = {}) => request(`/api/home${refresh ? '?refresh=true' : ''}`, { signal });

export const getCatalog = ({ type = 'movie', language = 'All', genre = 'All', sort = 'featured', page = 1, signal } = {}) =>
  request(`/api/${type === 'series' || type === 'tv' ? 'series' : 'movies'}?${qs({ language, genre, sort, page })}`, { signal });

export const getTitle = (id, { signal } = {}) => request(`/api/title/${encodeURIComponent(id)}`, { signal });

// ---- accounts, user data, playback (available when the server runs with a database) ----
export const login = (email, password) => request('/api/auth/login', { method: 'POST', body: { email, password } });
export const register = (email, password, displayName) => request('/api/auth/register', { method: 'POST', body: { email, password, displayName } });
export const getMe = (opts) => request('/api/auth/me', opts);
export const updateProfile = (body) => request('/api/auth/me', { method: 'PATCH', body });
export const getServerWatchlist = () => request('/api/me/watchlist');
export const addServerWatchlist = (id) => request(`/api/me/watchlist/${encodeURIComponent(id)}`, { method: 'PUT' });
export const removeServerWatchlist = (id) => request(`/api/me/watchlist/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const getServerHistory = () => request('/api/me/history');
export const saveServerProgress = (id, position, duration) => request(`/api/me/history/${encodeURIComponent(id)}`, { method: 'PUT', body: { position, duration } });
export const getRecommendations = () => request('/api/me/recommendations');
export const getPlayback = (id, { signal } = {}) => request(`/api/title/${encodeURIComponent(id)}/playback`, { signal });
export const reportPlaybackError = (titleId, message) => request('/api/playback-error', { method: 'POST', body: { titleId, message } }).catch(() => {});
export const admin = {
  get: (path) => request(`/api/admin${path}`),
  send: (method, path, body) => request(`/api/admin${path}`, { method, body }),
  upload: (path, formData, onProgress) =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/admin${path}`);
      const token = getToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          /* non-JSON */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new ApiError(data?.error?.message || `Upload failed (${xhr.status})`, data?.error?.code, xhr.status));
      };
      xhr.onerror = () => reject(new ApiError('Network error during upload.', 'NETWORK_ERROR', 0));
      xhr.send(formData);
    }),
};

export const searchTitles = ({ q = '', type = 'all', language = 'All', genre = 'All', year = '', page = 1, signal } = {}) =>
  request(`/api/search?${qs({ q, type, language, genre, year, page })}`, { signal });

// Titles seen in any response, so the watchlist and quick-view can render without refetching.
const seen = new Map();
export const rememberTitles = (list = []) => {
  for (const t of list) if (t?.id) seen.set(t.id, { ...seen.get(t.id), ...t });
};
export const rememberTitle = (t) => rememberTitles([t]);
export const recallTitle = (id) => seen.get(id) ?? null;
