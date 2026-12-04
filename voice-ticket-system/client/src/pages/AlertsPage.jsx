// In-app alerts: what happened to the employee's tickets and the work they handle. Opening an
// alert marks it read.
import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { errorText } from './common.jsx';

export const alertText = (t, alert) =>
  t(`alert_${alert.kind}`, {
    number: alert.ticketNumber,
    department: alert.department || t('theHelpdesk'),
  });

export function AlertsPage({ api, t, notify, onAlertsRead }) {
  const [alerts, setAlerts] = useState(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get('/notifications')
      .then(setAlerts)
      .catch((err) => notify(errorText(t, err)));
  }, [api, t, notify, version]);

  async function markRead(body) {
    setBusy(true);
    try {
      await api.post('/notifications/read', body);
      setVersion((v) => v + 1);
      onAlertsRead();
    } catch (err) {
      notify(errorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  if (!alerts) return <section className="panel">…</section>;
  const unread = alerts.filter((alert) => !alert.readAt);
  return (
    <section className="panel" aria-labelledby="alerts-title">
      <h2 id="alerts-title">{t('alertsTitle')}</h2>
      <p>{t('alertsIntro')}</p>
      {unread.length > 0 && (
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={() => markRead({ all: true })}>
            {t('markAllRead')}
          </button>
        </div>
      )}
      {!alerts.length && <p>{t('alertsEmpty')}</p>}
      <ul className="alert-list">
        {alerts.map((alert) => (
          <li key={alert._id} className={alert.readAt ? '' : 'unread'}>
            <a
              href={`#/ticket/${alert.ticket}`}
              onClick={() => !alert.readAt && markRead({ ids: [alert._id] })}
            >
              {!alert.readAt && <span className="badge">{t('unread')}</span>} {alertText(t, alert)}
            </a>
            <small>{formatDate(alert.createdAt, t.locale)}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
