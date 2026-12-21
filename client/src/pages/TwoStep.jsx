// Two-step sign-in: the code step after the password, setting up an authenticator app, and
// turning it off. Admins must use it when the server requires it (user.mfa.required).
import { useEffect, useState } from 'react';
import { errorText } from './common.jsx';

function CodeInput({ t, value, onChange, id }) {
  return (
    <label htmlFor={id}>
      {t('mfaCode')}
      <input
        id={id}
        required
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]{6,7}"
        maxLength={7}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** After the password: the 6-digit code. `onSignedIn(token, user)` on success. */
export function MfaCodeStep({ t, api, challenge, employeeId, onSignedIn, onCancel }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api.post('/auth/mfa', { mfaToken: challenge, employeeId, code });
      onSignedIn(result.token, result.user);
    } catch (err) {
      setError(errorText(t, err));
      setCode('');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <p>{t('mfaStepIntro')}</p>
      <CodeInput t={t} id="mfa-sign-in-code" value={code} onChange={setCode} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="big" disabled={busy}>
        {busy ? t('signingIn') : t('signIn')}
      </button>
      <p className="aside">
        {t('mfaLostPhone')}{' '}
        <button type="button" className="link" onClick={onCancel}>
          {t('backToSignIn')}
        </button>
      </p>
    </form>
  );
}

/** Scan a QR code (or type the key), then confirm with a code. `onSession` gets the new session. */
export function MfaSetup({ api, t, onSession }) {
  const [setup, setSetup] = useState(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!setup) return undefined;
    let cancelled = false;
    // Loaded only for setup, so it is not part of every employee's first download.
    import('qrcode')
      .then(({ default: QRCode }) =>
        QRCode.toString(setup.uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
      )
      .then((svg) => !cancelled && setQr(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setup]);

  async function start() {
    setBusy(true);
    setError('');
    try {
      setQr('');
      setSetup(await api.post('/auth/mfa/setup'));
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const session = await api.post('/auth/mfa/enable', { code });
      onSession(session.token, session.user, t('mfaEnabled'));
    } catch (err) {
      setError(errorText(t, err));
      setCode('');
      setBusy(false);
    }
  }

  return (
    <div className="narrow-form">
      {!setup ? (
        <button className="secondary" disabled={busy} onClick={start}>
          {t('mfaStart')}
        </button>
      ) : (
        <form onSubmit={confirm} className="mfa-setup">
          <p>{t('mfaScan')}</p>
          {qr && <img className="qr" src={qr} alt={t('mfaQrAlt')} width="200" height="200" />}
          <p>
            {t('mfaKey')}: <code className="secret">{setup.secret.match(/.{1,4}/g).join(' ')}</code>
          </p>
          <CodeInput t={t} id="mfa-setup-code" value={code} onChange={setCode} />
          <button disabled={busy}>{t('mfaConfirm')}</button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The Account page section. */
export function TwoStepSettings({ api, user, t, onSession }) {
  const [form, setForm] = useState({ password: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });

  async function turnOff(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const session = await api.post('/auth/mfa/disable', form);
      setForm({ password: '', code: '' });
      onSession(session.token, session.user);
      setResult({ text: t('mfaDisabled'), error: false });
    } catch (err) {
      setResult({ text: errorText(t, err), error: true });
    } finally {
      setBusy(false);
    }
  }

  const enabled = user.mfa?.enabled;
  return (
    <>
      <h3>{t('mfaTitle')}</h3>
      <p>{t('mfaIntro')}</p>
      <dl className="facts">
        <dt>{t('mfaStatus')}</dt>
        <dd>{enabled ? t('mfaOn') : t('mfaOff')}</dd>
      </dl>
      {user.mfa?.required && <p>{t('mfaRequiredNote')}</p>}
      {!enabled && (
        <MfaSetup
          api={api}
          t={t}
          onSession={(token, newUser, text) => {
            onSession(token, newUser);
            setResult({ text, error: false });
          }}
        />
      )}
      {enabled && !user.mfa.required && (
        <form className="narrow-form" onSubmit={turnOff}>
          <label>
            {t('currentPassword')}
            <input
              required
              type="password"
              autoComplete="current-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <CodeInput
            t={t}
            id="mfa-off-code"
            value={form.code}
            onChange={(code) => setForm({ ...form, code })}
          />
          <button className="secondary" disabled={busy}>
            {t('mfaTurnOff')}
          </button>
        </form>
      )}
      {result.text && (
        <p className={result.error ? 'error' : 'notice'} role={result.error ? 'alert' : 'status'}>
          {result.text}
        </p>
      )}
    </>
  );
}

/** Shown instead of the app to an admin who must set up two-step sign-in first. */
export function MfaRequiredPage({ api, user, t, onSession, onSignOut }) {
  return (
    <main className="shell">
      <section className="panel" aria-labelledby="mfa-required-title">
        <h2 id="mfa-required-title">{t('mfaSetupNeededTitle')}</h2>
        <p>
          {user.name} · {user.employeeId}
        </p>
        <p>{t('mfaSetupNeededIntro')}</p>
        <MfaSetup api={api} t={t} onSession={onSession} />
        <div className="actions">
          <button className="secondary" onClick={onSignOut}>
            {t('signOut')}
          </button>
        </div>
      </section>
    </main>
  );
}
