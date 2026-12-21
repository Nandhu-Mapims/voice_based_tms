import { useEffect, useState } from 'react';
import { errorText } from './common.jsx';
import { SignInFrame } from './SignIn.jsx';

function MobileInput({ t, value, onChange, ...props }) {
  return (
    <input
      type="tel"
      inputMode="tel"
      autoComplete="tel-national"
      maxLength="20"
      placeholder={t('mobilePlaceholder')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...props}
    />
  );
}

/** After sign-in, while the employee has no confirmed WhatsApp number: ask for it, or "Later". */
export function ContactPage({ api, user, t, onLanguage, onDone }) {
  const [onRecord, setOnRecord] = useState(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/me/profile')
      .then((profile) => setOnRecord(profile.phone))
      .catch(() => {}); // the form works without it
  }, [api]);

  async function save(path, body) {
    setBusy(true);
    setError('');
    try {
      await api.patch(path, body);
      onDone();
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  return (
    <SignInFrame t={t} onLanguage={onLanguage} title={t('contactTitle')} intro={t('contactIntro')}>
      <p className="aside">
        {user.name} · {user.employeeId}
      </p>
      {onRecord && (
        <>
          <p>
            {t('mobileOnRecord')}: <strong>{onRecord}</strong>
          </p>
          <button
            type="button"
            className="big"
            disabled={busy}
            onClick={() => save('/me/notifications', { confirmPhone: true })}
          >
            {t('confirmNumber')}
          </button>
        </>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save('/me/profile', { phone });
        }}
      >
        <label>
          {onRecord ? t('otherWhatsappNumber') : t('whatsappNumber')}
          <MobileInput t={t} required value={phone} onChange={setPhone} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className={onRecord ? 'secondary' : 'big'} disabled={busy}>
          {t('saveNumber')}
        </button>
      </form>
      <p className="aside">
        <button type="button" className="ghost" disabled={busy} onClick={onDone}>
          {t('later')}
        </button>
      </p>
    </SignInFrame>
  );
}

/** The details an employee keeps up to date themselves. Name and department come from HR. */
export function ProfileForm({ api, t, onSaved }) {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });
  const set = (field) => (value) => setForm({ ...form, [field]: value });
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
      show(await api.patch('/me/profile', phone.trim() ? form : rest));
      setResult({ text: t('preferencesSaved'), error: false });
      onSaved();
    } catch (err) {
      setResult({ text: errorText(t, err), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h3>{t('yourDetails')}</h3>
      <p>{t('yourDetailsIntro')}</p>
      {form && (
        <form onSubmit={submit} className="narrow-form">
          <label>
            {saved.phone ? t('newWhatsappNumber') : t('whatsappNumber')}
            <MobileInput
              t={t}
              value={form.phone}
              onChange={set('phone')}
              aria-describedby={saved.phone ? 'profile-phone-hint' : undefined}
            />
          </label>
          {saved.phone && (
            <small id="profile-phone-hint">{t('keepNumberHint', { phone: saved.phone })}</small>
          )}
          <label>
            {t('email')}
            <input
              type="email"
              autoComplete="email"
              maxLength="200"
              value={form.email}
              onChange={(e) => set('email')(e.target.value)}
            />
          </label>
          <label>
            {t('designation')}
            <input
              maxLength="200"
              value={form.designation}
              onChange={(e) => set('designation')(e.target.value)}
            />
          </label>
          <button disabled={busy}>{t('saveDetails')}</button>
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
