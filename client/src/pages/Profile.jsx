import { useEffect, useId, useRef, useState } from 'react';
import { errorText } from './common.jsx';

export const emptyProfile = { phone: null, email: null, designation: null };

/** Form values for a profile. `phone: null` keeps the number on record (it is shown masked). */
export const profileForm = (profile) => ({
  phone: profile.phone ? null : '',
  email: profile.email ?? '',
  designation: profile.designation ?? '',
});

/** What to send. With `confirm`, keeping the number on record says it is their WhatsApp number. */
export function profileBody({ phone, ...rest }, { confirm }) {
  if (phone?.trim()) return { ...rest, phone };
  return phone === null && confirm ? { ...rest, confirmPhone: true } : rest;
}

/** Loads and saves the details an employee keeps up to date themselves. */
function useProfile({ api, t, onSaved, confirmOnRecord = false }) {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });
  const show = (profile) => {
    setSaved(profile);
    setForm(profileForm(profile));
  };

  useEffect(() => {
    api
      .get('/me/profile')
      .then(show)
      .catch((err) => setResult({ text: errorText(t, err), error: true }));
  }, [api, t]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const body = profileBody(form, { confirm: confirmOnRecord });
      show(await api.patch('/me/profile', body));
      setResult({ text: t('preferencesSaved'), error: false });
      onSaved();
    } catch (err) {
      setResult({ text: errorText(t, err), error: true });
    } finally {
      setBusy(false);
    }
  }
  return { saved, form, setForm, busy, result, submit };
}

/** The number on record (from the HR file) with "Change", or an empty box. */
function PhoneField({ t, saved, value, onChange, required }) {
  const id = useId();
  const kept = value === null;
  return (
    <div className="phone-field">
      <label htmlFor={id}>
        <span>
          {t('whatsappNumber')} {!required && <span className="optional">{t('optional')}</span>}
        </span>
      </label>
      <div className="phone-box">
        {!kept && <span aria-hidden="true">+91</span>}
        <input
          id={id}
          key={kept ? 'kept' : 'typed'}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          maxLength="20"
          required={required}
          readOnly={kept}
          autoFocus={!kept && Boolean(saved.phone)}
          placeholder={t('mobilePlaceholder')}
          value={kept ? saved.phone : value}
          onChange={(e) => onChange(e.target.value)}
        />
        {saved.phone && (
          <button type="button" className="ghost" onClick={() => onChange(kept ? '' : null)}>
            {kept ? t('change') : t('cancel')}
          </button>
        )}
      </div>
    </div>
  );
}

export function ProfileFields({ t, saved, form, setForm, phoneRequired = false }) {
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  return (
    <>
      <label>
        {t('designation')}
        <input maxLength="200" required value={form.designation} onChange={set('designation')} />
      </label>
      <div className="grid2">
        <PhoneField
          t={t}
          saved={saved}
          required={phoneRequired}
          value={form.phone}
          onChange={(phone) => setForm({ ...form, phone })}
        />
        <label>
          <span>
            {t('email')} <span className="optional">{t('optional')}</span>
          </span>
          <input
            type="email"
            autoComplete="email"
            maxLength="200"
            value={form.email}
            onChange={set('email')}
          />
        </label>
      </div>
    </>
  );
}

const Result = ({ result }) =>
  result.text && (
    <p className={result.error ? 'error' : 'notice'} role={result.error ? 'alert' : 'status'}>
      {result.text}
    </p>
  );

/** After sign-in, while the employee has no confirmed WhatsApp number: a popup for their details. */
export function DetailsPopup({ api, user, t, onDone }) {
  const dialogRef = useRef(null);
  const profile = useProfile({ api, t, onSaved: onDone, confirmOnRecord: true });

  useEffect(() => {
    if (!dialogRef.current.open) dialogRef.current.showModal();
    // Start at the popup itself, not at "Later" (the fields are still loading).
    dialogRef.current.focus();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      className="popup"
      aria-labelledby="details-title"
      onClose={onDone}
    >
      <h2 id="details-title">{t('detailsTitle')}</h2>
      <p>{t('detailsIntro')}</p>
      <dl className="facts">
        <dt>{t('you')}</dt>
        <dd>
          {user.name} · {user.employeeId}
        </dd>
        <dt>{t('homeDepartment')}</dt>
        <dd>{user.department ?? '—'}</dd>
      </dl>
      <form onSubmit={profile.submit}>
        {profile.form && <ProfileFields t={t} {...profile} phoneRequired />}
        <Result result={profile.result} />
        <div className="popup-actions">
          <button type="button" className="ghost" onClick={onDone}>
            {t('later')}
          </button>
          <button disabled={profile.busy || !profile.form}>{t('saveDetails')}</button>
        </div>
      </form>
    </dialog>
  );
}

/** The same details on the Account page. Name and department come from HR. */
export function ProfileForm({ api, t, onSaved }) {
  const profile = useProfile({ api, t, onSaved });
  return (
    <>
      <h3>{t('yourDetails')}</h3>
      <p>{t('yourDetailsIntro')}</p>
      {profile.form && (
        <form onSubmit={profile.submit} className="narrow-form">
          <ProfileFields t={t} {...profile} />
          <button disabled={profile.busy}>{t('saveDetails')}</button>
        </form>
      )}
      <Result result={profile.result} />
    </>
  );
}
