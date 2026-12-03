import { useState } from 'react';
import { createApi } from '../api.js';
import { LANGUAGES } from '../i18n.js';

const publicApi = createApi('');

export function LanguagePicker({ t, onChange }) {
  return (
    <div className="language" role="group" aria-label={t('language')}>
      {LANGUAGES.map((language) => (
        <button
          key={language.code}
          type="button"
          className="chip"
          lang={language.code}
          aria-pressed={t.code === language.code}
          onClick={() => onChange(language.code)}
        >
          {language.label}
        </button>
      ))}
    </div>
  );
}

function SignInFrame({ t, onLanguage, title, intro, notice, children }) {
  return (
    <main className="shell login">
      <LanguagePicker t={t} onChange={onLanguage} />
      <small>{t('tagline')}</small>
      <h1>{t('appName')}</h1>
      <h2>{title}</h2>
      <p>{intro}</p>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {children}
    </main>
  );
}

const errorText = (t, err) => (err.status === 0 ? t('networkError') : err.message);

export function LoginPage({ t, onLanguage, onSignedIn, notice }) {
  const [form, setForm] = useState({ employeeId: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await publicApi.post('/auth/login', form);
      onSignedIn(result.token, result.user);
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  return (
    <SignInFrame
      t={t}
      onLanguage={onLanguage}
      title={t('signIn')}
      intro={t('signInIntro')}
      notice={notice}
    >
      <form onSubmit={submit}>
        <label>
          {t('employeeId')}
          <input
            required
            autoComplete="username"
            autoCapitalize="characters"
            value={form.employeeId}
            onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
          />
        </label>
        <label>
          {t('password')}
          <input
            required
            type="password"
            autoComplete="current-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="big" disabled={busy}>
          {busy ? t('signingIn') : t('signIn')}
        </button>
      </form>
      <p className="aside">
        {t('firstTime')} <a href="#/activate">{t('useCode')}</a>
      </p>
    </SignInFrame>
  );
}

export function ActivatePage({ t, onLanguage, onSignedIn }) {
  const [form, setForm] = useState({ employeeId: '', code: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  async function submit(event) {
    event.preventDefault();
    if (form.newPassword !== form.confirm) return setError(t('passwordsDiffer'));
    setBusy(true);
    setError('');
    try {
      const { employeeId, code, newPassword } = form;
      const result = await publicApi.post('/auth/activate', { employeeId, code, newPassword });
      window.location.hash = '#/new';
      onSignedIn(result.token, result.user);
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  return (
    <SignInFrame
      t={t}
      onLanguage={onLanguage}
      title={t('activateTitle')}
      intro={t('activateIntro')}
    >
      <form onSubmit={submit}>
        <label>
          {t('employeeId')}
          <input
            required
            autoComplete="username"
            autoCapitalize="characters"
            value={form.employeeId}
            onChange={set('employeeId')}
          />
        </label>
        <label>
          {t('code')}
          <input
            required
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck="false"
            placeholder="XXXX-XXXX"
            value={form.code}
            onChange={set('code')}
          />
        </label>
        <label>
          {t('newPassword')}
          <input
            required
            type="password"
            minLength="12"
            autoComplete="new-password"
            aria-describedby="password-rule"
            value={form.newPassword}
            onChange={set('newPassword')}
          />
        </label>
        <small id="password-rule">{t('passwordRule')}</small>
        <label>
          {t('confirmPassword')}
          <input
            required
            type="password"
            minLength="12"
            autoComplete="new-password"
            value={form.confirm}
            onChange={set('confirm')}
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="big" disabled={busy}>
          {t('savePassword')}
        </button>
      </form>
      <p className="aside">
        <a href="#/">{t('backToSignIn')}</a>
      </p>
    </SignInFrame>
  );
}
