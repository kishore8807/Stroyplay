import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import MovieCard from '../components/MovieCard';
import { useAuth } from '../context/AuthContext';
import { getRecommendations, rememberTitles, updateProfile } from '../lib/api';
import { LANGUAGES } from '../lib/constants';

export default function Account() {
  const { user, ready, signIn, signUp, signOut, setUser, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState('signin');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [recs, setRecs] = useState([]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => {
    if (!user) return;
    getRecommendations()
      .then((r) => {
        rememberTitles(r.items);
        setRecs(r.items.slice(0, 6));
      })
      .catch(() => {});
  }, [user]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'signin') await signIn(form.email, form.password);
      else await signUp(form.email, form.password, form.name);
      setForm({ email: '', password: '', name: '' });
    } catch (err) {
      setError(err.status === 404 ? 'Accounts are not enabled on this server.' : err.message);
    } finally {
      setBusy(false);
    }
  };

  const savePrefs = async (patch) => {
    setSaved('');
    try {
      const { user: next } = await updateProfile(patch);
      setUser(next);
      setSaved('Saved');
    } catch (err) {
      setError(err.message);
    }
  };

  if (!ready) return <div className="page page--catalog" aria-busy="true" />;

  if (!user)
    return (
      <div className="page page--catalog">
        <header className="page-head">
          <p className="eyebrow">Account</p>
          <h1>{mode === 'signin' ? 'Sign in' : 'Create your account'}</h1>
          <p className="page-head__lede">Sync your watchlist and continue watching across devices.</p>
        </header>
        <form className="auth-card contact-form" onSubmit={submit} noValidate>
          {mode === 'signup' && (
            <div className="field field--full">
              <label htmlFor="name">Name</label>
              <input id="name" value={form.name} onChange={set('name')} autoComplete="name" maxLength={60} />
            </div>
          )}
          <div className="field field--full">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
          </div>
          <div className="field field--full">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" value={form.password} onChange={set('password')} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={8} required />
            {mode === 'signup' && <span className="field__note">At least 8 characters.</span>}
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>
          <button className="link-btn" type="button" onClick={() => (setMode(mode === 'signin' ? 'signup' : 'signin'), setError(''))}>
            {mode === 'signin' ? 'New here? Create an account' : 'Already have an account? Sign in'}
          </button>
        </form>
      </div>
    );

  return (
    <div className="page page--catalog">
      <header className="page-head">
        <p className="eyebrow">Account</p>
        <h1>{user.displayName || user.email}</h1>
        <p className="page-head__lede">{user.email}</p>
      </header>
      <div className="auth-card contact-form">
        <div className="field">
          <label htmlFor="lang">Preferred language</label>
          <select id="lang" value={user.languagePref ?? ''} onChange={(e) => savePrefs({ languagePref: e.target.value || null })}>
            <option value="">No preference</option>
            {LANGUAGES.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </div>
        {saved && <p className="field__note">{saved}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="empty-state__actions">
          <Link className="btn btn-ghost" to="/watchlist">
            My Watchlist
          </Link>
          {isAdmin && (
            <Link className="btn btn-ghost" to="/admin">
              Admin dashboard
            </Link>
          )}
          <button className="btn btn-quiet" type="button" onClick={() => (signOut(), navigate('/'))}>
            Sign out
          </button>
        </div>
      </div>
      {recs.length > 0 && (
        <section aria-labelledby="recs">
          <h2 id="recs" className="section-title">
            Recommended for you
          </h2>
          <div className="grid">
            {recs.map((m) => (
              <MovieCard key={m.id} movie={m} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
