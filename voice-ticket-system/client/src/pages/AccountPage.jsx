import { useState } from 'react';
import { errorText } from './common.jsx';

export function AccountPage({ api, user, t, onSession }) {
  const empty = { currentPassword: '', newPassword: '', confirm: '' };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState({ text: '', error: false });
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
    </section>
  );
}
