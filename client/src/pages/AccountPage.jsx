import { useEffect, useState } from 'react';
import { errorText } from './common.jsx';
import { PasswordField } from './PasswordField.jsx';
import { ProfileForm } from './Profile.jsx';
import { RatingSummary, StarsView } from './Ratings.jsx';
import { TwoStepSettings } from './TwoStep.jsx';

const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || '?';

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
  // Stars on tickets this person resolved; shown only to someone who has some.
  const [ratings, setRatings] = useState(null);
  useEffect(() => {
    api
      .get('/me/ratings')
      .then(setRatings)
      .catch(() => setRatings(null));
  }, [api]);
  const rated = ratings?.count > 0;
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
    <section className="account" aria-labelledby="account-title">
      <div className="panel account-head">
        <span className="account-avatar" aria-hidden="true">
          {initials(user.name)}
        </span>
        <div className="account-who">
          <h2 id="account-title">{t('accountTitle')}</h2>
          <dl className="account-facts">
            <div>
              <dt>{t('you')}</dt>
              <dd>{user.name}</dd>
            </div>
            <div>
              <dt>{t('employeeId')}</dt>
              <dd>{user.employeeId}</dd>
            </div>
            {user.department && (
              <div>
                <dt>{t('homeDepartment')}</dt>
                <dd>{user.department}</dd>
              </div>
            )}
          </dl>
        </div>
        {rated && (
          <div className="account-score">
            <strong>{ratings.average.toFixed(1)}</strong>
            <span>
              <StarsView value={ratings.average} label={t('ratingOf', { n: ratings.average })} />
              <small>
                {ratings.count === 1 ? t('ratingsOne') : t('ratingsMany', { n: ratings.count })}
              </small>
            </span>
          </div>
        )}
      </div>
      <div className="account-grid">
        <section className="panel account-card">
          <ProfileForm api={api} t={t} onSaved={() => setProfileVersion((v) => v + 1)} />
        </section>
        <section className="panel account-card">
          <h3>{t('changePassword')}</h3>
          <form onSubmit={submit}>
            <PasswordField
              t={t}
              label={t('currentPassword')}
              autoComplete="current-password"
              value={form.currentPassword}
              onChange={set('currentPassword')}
            />
            <PasswordField
              t={t}
              label={t('newPassword')}
              minLength="6"
              autoComplete="new-password"
              aria-describedby="account-password-rule"
              value={form.newPassword}
              onChange={set('newPassword')}
            />
            <small id="account-password-rule">{t('passwordRule')}</small>
            <PasswordField
              t={t}
              label={t('confirmPassword')}
              minLength="6"
              autoComplete="new-password"
              value={form.confirm}
              onChange={set('confirm')}
            />
            {result.text && (
              <p
                className={result.error ? 'error' : 'notice'}
                role={result.error ? 'alert' : 'status'}
              >
                {result.text}
              </p>
            )}
            <button disabled={busy}>{t('changePassword')}</button>
          </form>
        </section>
        {rated && (
          <section className="panel account-card">
            <h3>{t('ratingsTitle')}</h3>
            <p>{t('ratingsIntro')}</p>
            <RatingSummary t={t} ratings={ratings} />
          </section>
        )}
        <section className="panel account-card">
          <WhatsappSettings api={api} t={t} version={profileVersion} />
        </section>
        {/* Optional two-step sign-in is not offered; the section stays only for someone who
            already has it on (to turn it off) or an admin the server requires it of. */}
        {(user.mfa?.enabled || user.mfa?.required) && (
          <section className="panel account-card">
            <TwoStepSettings api={api} user={user} t={t} onSession={onSession} />
          </section>
        )}
      </div>
    </section>
  );
}
