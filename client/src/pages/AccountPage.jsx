import { useEffect, useState } from 'react';
import { errorText } from './common.jsx';
import { ProfileForm } from './Profile.jsx';
import { TwoStepSettings } from './TwoStep.jsx';

/** The employee's mobile number for WhatsApp alerts: confirm it, or opt out. */
function WhatsappSettings({ api, t, version }) {
  const [prefs, setPrefs] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });

  useEffect(() => {
    api
      .get('/me/notifications')
      .then(setPrefs)
      .catch((err) => setResult({ text: errorText(t, err), error: true }));
  }, [api, t, version]);

  async function save(body) {
    setBusy(true);
    try {
      const saved = await api.patch('/me/notifications', body);
      setPrefs({ ...prefs, ...saved });
      setResult({ text: t('preferencesSaved'), error: false });
    } catch (err) {
      setResult({ text: errorText(t, err), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h3>{t('whatsappTitle')}</h3>
      <p>{t('whatsappIntro')}</p>
      {prefs && (
        <>
          {!prefs.whatsappAvailable && <p className="notice">{t('whatsappOff')}</p>}
          {prefs.phone ? (
            <dl className="facts">
              <dt>{t('mobileOnRecord')}</dt>
              <dd>
                {prefs.phone} ·{' '}
                {prefs.phoneVerified ? t('numberConfirmed') : t('numberNotConfirmed')}
              </dd>
            </dl>
          ) : (
            <p>{t('noMobile')}</p>
          )}
          {prefs.phone && !prefs.phoneVerified && (
            <div className="narrow-form">
              <small id="confirm-number-hint">{t('confirmNumberHint')}</small>
              <button
                className="secondary"
                disabled={busy}
                aria-describedby="confirm-number-hint"
                onClick={() => save({ confirmPhone: true })}
              >
                {t('confirmNumber')}
              </button>
            </div>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={prefs.whatsappOptOut}
              disabled={busy}
              onChange={(e) => save({ whatsappOptOut: e.target.checked })}
            />
            {t('whatsappOptOut')}
          </label>
        </>
      )}
      {result.text && (
        <p className={result.error ? 'error' : 'notice'} role={result.error ? 'alert' : 'status'}>
          {result.text}
        </p>
      )}
    </>
  );
}

export function AccountPage({ api, user, t, onSession }) {
  const empty = { currentPassword: '', newPassword: '', confirm: '' };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });
  const [profileVersion, setProfileVersion] = useState(0);
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  async function submit(event) {
    event.preventDefault();
    if (form.newPassword !== form.confirm)
      return setResult({ text: t('passwordsDiffer'), error: true });
    setBusy(true);
    try {
      const session = await api.post('/auth/change-password', {
        currentPassword: form.currentPassword,
        newPassword: form.newPassword,
      });
      setForm(empty);
      setResult({ text: t('passwordChanged'), error: false });
      onSession(session.token, session.user);
    } catch (err) {
      setResult({ text: errorText(t, err), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="account-title">
      <h2 id="account-title">{t('accountTitle')}</h2>
      <dl className="facts">
        <dt>{t('you')}</dt>
        <dd>{user.name}</dd>
        <dt>{t('employeeId')}</dt>
        <dd>{user.employeeId}</dd>
        <dt>{t('homeDepartment')}</dt>
        <dd>{user.department ?? '—'}</dd>
      </dl>
      <ProfileForm api={api} t={t} onSaved={() => setProfileVersion((v) => v + 1)} />
      <h3>{t('changePassword')}</h3>
      <form onSubmit={submit} className="narrow-form">
        <label>
          {t('currentPassword')}
          <input
            required
            type="password"
            autoComplete="current-password"
            value={form.currentPassword}
            onChange={set('currentPassword')}
          />
        </label>
        <label>
          {t('newPassword')}
          <input
            required
            type="password"
            minLength="12"
            autoComplete="new-password"
            aria-describedby="account-password-rule"
            value={form.newPassword}
            onChange={set('newPassword')}
          />
        </label>
        <small id="account-password-rule">{t('passwordRule')}</small>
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
        {result.text && (
          <p className={result.error ? 'error' : 'notice'} role={result.error ? 'alert' : 'status'}>
            {result.text}
          </p>
        )}
        <button disabled={busy}>{t('changePassword')}</button>
      </form>
      {/* Optional two-step sign-in is not offered; the section stays only for someone who already
          has it on (to turn it off) or an admin the server requires it of. */}
      {(user.mfa?.enabled || user.mfa?.required) && (
        <TwoStepSettings api={api} user={user} t={t} onSession={onSession} />
      )}
      <WhatsappSettings api={api} t={t} version={profileVersion} />
    </section>
  );
}
