import { useEffect, useState } from 'react';
import { errorText } from './common.jsx';
import { Icon } from '../icons.jsx';
import { PasswordField } from './PasswordField.jsx';
import { emptyProfile, profileBody, profileForm, ProfileFields } from './Profile.jsx';
import { LanguagePicker } from './SignIn.jsx';

const MIN_PASSWORD = 6;

/**
 * After a sign-in with the default password: the only screen until the employee has checked their
 * details (filled in from the HR file) and chosen a password of their own. The API refuses
 * everything else with PASSWORD_CHANGE_REQUIRED.
 */
export function WelcomePage({ api, user, t, onLanguage, onSession, onSignOut }) {
  const [saved, setSaved] = useState(emptyProfile);
  const [form, setForm] = useState(() => profileForm({ designation: user.designation }));
  const [password, setPassword] = useState({ first: '', second: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/me/profile')
      .then((profile) => {
        setSaved(profile);
        setForm(profileForm(profile));
      })
      .catch(() => {}); // the form works without it
  }, [api]);

  const id = user.employeeId.toLowerCase();
  const rules = [
    { text: t('ruleLength'), ok: password.first.length >= MIN_PASSWORD },
    {
      text: t('ruleNotId'),
      ok: password.first !== '' && !(id.length >= 3 && password.first.toLowerCase().includes(id)),
    },
    { text: t('ruleMatch'), ok: password.first !== '' && password.first === password.second },
  ];

  async function submit(event) {
    event.preventDefault();
    const broken = rules.find((rule) => !rule.ok);
    if (broken) return setError(broken.text);
    setBusy(true);
    setError('');
    try {
      const result = await api.post('/auth/change-password', {
        newPassword: password.first,
        details: profileBody(form, { confirm: true }),
      });
      onSession(result.token, result.user);
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  return (
    <div className="welcome-page">
      <main className="welcome-card">
        <div className="welcome-top">
          <LanguagePicker t={t} onChange={onLanguage} />
          <button type="button" className="ghost" onClick={onSignOut}>
            <Icon name="logout" size={18} />
            <span>{t('signOut')}</span>
          </button>
        </div>
        <h1>{t('welcome', { name: user.name })}</h1>
        <p>{t('welcomeIntro')}</p>
        <p className="welcome-id">
          <span>{t('employeeId')}</span> <strong>{user.employeeId}</strong>
          <span aria-hidden="true"> · </span>
          <span>{t('homeDepartment')}</span> <strong>{user.department ?? '—'}</strong>
        </p>
        <form onSubmit={submit}>
          <ProfileFields t={t} saved={saved} form={form} setForm={setForm} />
          <fieldset className="welcome-password">
            <legend>{t('setPassword')}</legend>
            <div className="grid2">
              <PasswordField
                t={t}
                label={t('newPassword')}
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
                aria-describedby="password-rules"
                value={password.first}
                onChange={(e) => setPassword({ ...password, first: e.target.value })}
              />
              <PasswordField
                t={t}
                label={t('confirmPassword')}
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
                value={password.second}
                onChange={(e) => setPassword({ ...password, second: e.target.value })}
              />
            </div>
            <ul id="password-rules" className="rules">
              {rules.map((rule) => (
                <li key={rule.text} className={rule.ok ? 'ok' : undefined}>
                  <Icon name={rule.ok ? 'check' : 'close'} size={15} />
                  {rule.text}
                </li>
              ))}
            </ul>
          </fieldset>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="big" disabled={busy}>
            {t('saveAndContinue')}
          </button>
        </form>
      </main>
    </div>
  );
}
