import { useId, useState } from 'react';
import { Icon } from '../icons.jsx';

/** A labelled password box with an eye button that shows or hides what was typed. */
export function PasswordField({ t, label, ...props }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const action = visible ? t('hidePassword') : t('showPassword');
  return (
    <div className="password-field">
      <label htmlFor={id}>{label}</label>
      <div className="password-box">
        <input
          id={id}
          required
          autoCapitalize="none"
          spellCheck="false"
          {...props}
          type={visible ? 'text' : 'password'}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={action}
          title={action}
          onClick={() => setVisible((v) => !v)}
        >
          <Icon name={visible ? 'eyeOff' : 'eye'} size={19} />
        </button>
      </div>
    </div>
  );
}
