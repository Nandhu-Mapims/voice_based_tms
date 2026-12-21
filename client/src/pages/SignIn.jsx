import { useState } from 'react';
import { createApi } from '../api.js';
import { LANGUAGES } from '../i18n.js';
import { Icon } from '../icons.jsx';
import { MfaCodeStep } from './TwoStep.jsx';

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

export function SignInFrame({ t, onLanguage, title, intro, notice, children }) {
  return (
    <div className="login-page">
      <aside className="login-hero">
        <div className="hero-brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="shield" size={22} />
          </span>
          <span>{t('appName')}</span>
        </div>
        <div className="hero-copy">
          <p className="hero-title">{t('heroTitle')}</p>
          <ul className="hero-points">
            <li>
              <span aria-hidden="true">
                <Icon name="mic" size={18} />
              </span>
              {t('heroVoice')}
            </li>
            <li>
              <span aria-hidden="true">
                <Icon name="route" size={18} />
              </span>
              {t('heroRoute')}
            </li>
            <li>
              <span aria-hidden="true">
                <Icon name="check" size={18} />
              </span>
              {t('heroTrack')}
            </li>
          </ul>
        </div>
        <small className="hero-foot">{t('tagline')}</small>
      </aside>
      <main className="shell login">
        <div className="login-top">
          <span className="brand-mark login-mark" aria-hidden="true">
            <Icon name="shield" size={22} />
          </span>
          <LanguagePicker t={t} onChange={onLanguage} />
        </div>
        <small className="login-tagline">{t('tagline')}</small>
        <h1>{t('appName')}</h1>
        <h2>{title}</h2>
        {intro && <p>{intro}</p>}
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {children}
      </main>
    </div>
  );
}

const errorText = (t, err) => (err.status === 0 ? t('networkError') : err.message);

export function LoginPage({ t, onLanguage, onSignedIn, notice }) {
  const [form, setForm] = useState({ employeeId: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Set when the account uses two-step sign-in: the token proving the password step.
  const [challenge, setChallenge] = useState('');

  async function signIn(credentials) {
    setBusy(true);
    setError('');
    try {
      const result = await publicApi.post('/auth/login', credentials);
      if (result.mfaRequired) {
        setChallenge(result.mfaToken);
        setForm({ ...credentials, password: '' });
        setBusy(false);
      } else onSignedIn(result.token, result.user);
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    signIn(form);
  }

  if (challenge)
    return (
      <SignInFrame t={t} onLanguage={onLanguage} title={t('mfaStepTitle')} intro="">
        <MfaCodeStep
          t={t}
          api={publicApi}
          challenge={challenge}
          employeeId={form.employeeId}
          onSignedIn={onSignedIn}
          onCancel={() => setChallenge('')}
        />
      </SignInFrame>
    );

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
      <p className="aside">{t('firstTime')}</p>
      <p className="aside">{t('forgotPassword')}</p>
    </SignInFrame>
  );
}

/**
 * After a sign-in with the default password: the only screen until the employee has chosen a
 * password of their own (the API refuses everything else with PASSWORD_CHANGE_REQUIRED).
 */
export function ChoosePasswordPage({ api, user, t, onLanguage, onSession, onSignOut }) {
  const [form, setForm] = useState({ newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  async function submit(event) {
    event.preventDefault();
    if (form.newPassword !== form.confirm) return setError(t('passwordsDiffer'));
    setBusy(true);
    setError('');
    try {
      const result = await api.post('/auth/change-password', { newPassword: form.newPassword });
      onSession(result.token, result.user);
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  return (
    <SignInFrame
      t={t}
      onLanguage={onLanguage}
      title={t('choosePasswordTitle')}
      intro={t('choosePasswordIntro')}
    >
      <p className="aside">
        {user.name} · {user.employeeId}
      </p>
      <form onSubmit={submit}>
        <label>
          {t('newPassword')}
          <input
            required
            autoFocus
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
        <button type="button" className="ghost" onClick={onSignOut}>
          {t('signOut')}
        </button>
      </p>
    </SignInFrame>
  );
}
