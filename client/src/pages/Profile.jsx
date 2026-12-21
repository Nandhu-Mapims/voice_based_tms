import { useEffect, useRef, useState } from 'react';
import { errorText } from './common.jsx';

/** Loads and saves the details an employee keeps up to date themselves. */
function useProfile({ api, t, onSaved, confirmOnRecord = false }) {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });
  const show = (profile) => {
    setSaved(profile);
    setForm({ phone: '', email: profile.email ?? '', designation: profile.designation ?? '' });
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
      // The number on record is shown masked, so an empty box means "keep it".
      const { phone, ...rest } = form;
      const body = phone.trim()
        ? form
        : { ...rest, ...(confirmOnRecord && { confirmPhone: true }) };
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

function ProfileFields({ t, saved, form, setForm, phoneHint, phoneRequired }) {
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  return (
    <>
      <label>
        {t('whatsappNumber')}
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          maxLength="20"
          placeholder={t('mobilePlaceholder')}
          required={phoneRequired && !saved.phone}
          aria-describedby={saved.phone ? 'profile-phone-hint' : undefined}
          value={form.phone}
          onChange={set('phone')}
        />
      </label>
      {saved.phone && <small id="profile-phone-hint">{t(phoneHint, { phone: saved.phone })}</small>}
      <label>
        {t('emailOptional')}
        <input
          type="email"
          autoComplete="email"
          maxLength="200"
          value={form.email}
          onChange={set('email')}
        />
      </label>
      <label>
        {t('designation')}
        <input
          maxLength="200"
          required={phoneRequired}
          value={form.designation}
          onChange={set('designation')}
        />
      </label>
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
        {profile.form && (
          <ProfileFields t={t} {...profile} phoneHint="confirmOnRecordHint" phoneRequired />
        )}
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
          <ProfileFields t={t} {...profile} phoneHint="keepNumberHint" />
          <button disabled={profile.busy}>{t('saveDetails')}</button>
        </form>
      )}
      <Result result={profile.result} />
    </>
  );
}
