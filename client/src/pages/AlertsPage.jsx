// In-app alerts: what happened to the employee's tickets and the work they handle. Opening an
// alert, or "Mark as read" beside it, marks it read; the list is grouped by day, can show only the
// new ones, and refreshes every minute and when the window comes back into view.
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../icons.jsx';
import { errorText } from './common.jsx';

const REFRESH_MS = 60 * 1000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// How each kind of alert looks. `action`: it asks the reader to do something (a tag says what).
const KINDS = {
  ASSIGNED: { icon: 'inbox', tone: 'primary', action: true },
  SENT_TO_DEPARTMENT: { icon: 'route', tone: 'primary' },
  TRANSFER_REQUESTED: { icon: 'route', tone: 'warning', action: true },
  TRANSFER_DECLINED: { icon: 'route', tone: 'neutral' },
  INFO_REQUESTED: { icon: 'message', tone: 'warning', action: true },
  INFO_ADDED: { icon: 'message', tone: 'teal', action: true },
  REPLY: { icon: 'message', tone: 'primary' },
  WORK_STARTED: { icon: 'settings', tone: 'teal' },
  RESOLVED: { icon: 'check', tone: 'success', action: true },
  REOPENED: { icon: 'back', tone: 'warning' },
  CLOSED: { icon: 'check', tone: 'neutral' },
  CANCELLED: { icon: 'close', tone: 'neutral' },
  SLA_WARNING: { icon: 'clock', tone: 'warning', action: true },
  ESCALATED: { icon: 'alert', tone: 'danger', action: true },
};
const kindOf = (kind) => KINDS[kind] ?? { icon: 'bell', tone: 'neutral' };

export const alertText = (t, alert) =>
  t(`alert_${alert.kind}`, {
    number: alert.ticketNumber,
    department: alert.department || t('theHelpdesk'),
  });

/** The alert's sentence with the ticket number set apart, so it is easy to spot. */
function AlertSentence({ t, alert }) {
  const text = alertText(t, alert);
  const number = alert.ticketNumber;
  const at = number ? text.indexOf(number) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span className="al-number ticket-number">{number}</span>
      {text.slice(at + number.length)}
    </>
  );
}

const capitalise = (text) => text.charAt(0).toLocaleUpperCase() + text.slice(1);
const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** "Today", "Yesterday", or the date, in the reader's language. */
function dayLabel(t, date, now) {
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days <= 1) {
    const relative = new Intl.RelativeTimeFormat(t.locale, { numeric: 'auto' });
    return capitalise(relative.format(-days, 'day'));
  }
  return date.toLocaleDateString(t.locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}

/** "5 minutes ago" for the last day, the time of day before that. */
function timeLabel(t, date, now) {
  const elapsed = now - date;
  const relative = new Intl.RelativeTimeFormat(t.locale, { numeric: 'auto' });
  if (elapsed < MINUTE) return relative.format(0, 'second');
  if (elapsed < HOUR) return relative.format(-Math.floor(elapsed / MINUTE), 'minute');
  if (elapsed < 12 * HOUR) return relative.format(-Math.floor(elapsed / HOUR), 'hour');
  return date.toLocaleTimeString(t.locale, { hour: 'numeric', minute: '2-digit' });
}

function groupByDay(t, alerts, now) {
  const groups = [];
  for (const alert of alerts) {
    const date = new Date(alert.createdAt);
    const key = startOfDay(date).getTime();
    const last = groups.at(-1);
    if (last?.key === key) last.alerts.push(alert);
    else groups.push({ key, label: dayLabel(t, date, now), alerts: [alert] });
  }
  return groups;
}

function AlertRow({ t, alert, now, onOpen, onMarkRead }) {
  const meta = kindOf(alert.kind);
  const unread = !alert.readAt;
  const date = new Date(alert.createdAt);
  return (
    <li className={`al-item tone-${meta.tone}${unread ? ' unread' : ''}`}>
      <a className="al-link" href={`#/ticket/${alert.ticket}`} onClick={() => onOpen(alert)}>
        <span className="al-icon">
          <Icon name={meta.icon} size={18} />
        </span>
        <span className="al-body">
          <span className="al-text">
            {unread && <span className="visually-hidden">{t('unread')}: </span>}
            <AlertSentence t={t} alert={alert} />
          </span>
          <span className="al-meta">
            <time dateTime={alert.createdAt} title={date.toLocaleString(t.locale)}>
              {timeLabel(t, date, now)}
            </time>
            {meta.action && <span className="al-tag">{t(`alertAction_${alert.kind}`)}</span>}
          </span>
        </span>
        <Icon name="chevron" size={18} />
      </a>
      {unread && (
        <button
          type="button"
          className="al-mark"
          title={t('alertsMarkRead')}
          aria-label={`${t('alertsMarkRead')}: ${alertText(t, alert)}`}
          onClick={() => onMarkRead([alert._id])}
        >
          <Icon name="check" size={16} />
        </button>
      )}
    </li>
  );
}

function Empty({ icon, title, text }) {
  return (
    <div className="al-empty">
      <span className="al-empty-icon">
        <Icon name={icon} size={26} />
      </span>
      <strong>{title}</strong>
      {text && <p>{text}</p>}
    </div>
  );
}

export function AlertsPage({ api, t, notify, onAlertsRead }) {
  const [alerts, setAlerts] = useState(null);
  const [failed, setFailed] = useState('');
  const [version, setVersion] = useState(0);
  const [filter, setFilter] = useState('all');
  const [now, setNow] = useState(() => new Date());

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/notifications')
      .then((items) => {
        if (cancelled) return;
        setAlerts(items);
        setFailed('');
        setNow(new Date());
      })
      .catch((err) => !cancelled && setFailed(errorText(t, err)));
    return () => {
      cancelled = true;
    };
  }, [api, t, version]);

  // New alerts arrive without a reload: every minute, and when the window is back in view.
  useEffect(() => {
    const timer = setInterval(reload, REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  // Marked read on screen at once; the server is told, and a failure brings the list back.
  async function markRead(body) {
    const readAt = new Date().toISOString();
    setAlerts((current) =>
      current?.map((alert) =>
        !alert.readAt && (body.all || body.ids.includes(alert._id)) ? { ...alert, readAt } : alert,
      ),
    );
    try {
      await api.post('/notifications/read', body);
      onAlertsRead();
    } catch (err) {
      notify(errorText(t, err));
      reload();
    }
  }

  if (!alerts && failed)
    return (
      <section className="panel al-page">
        <h2>{t('alertsTitle')}</h2>
        <p className="error" role="alert">
          {t('alertsLoadFailed')} {failed}
        </p>
        <button type="button" onClick={reload}>
          {t('alertsTryAgain')}
        </button>
      </section>
    );
  if (!alerts)
    return (
      <section className="panel al-page" aria-busy="true">
        <h2>{t('alertsTitle')}</h2>
        <div className="al-skeleton" />
        <div className="al-skeleton" />
        <div className="al-skeleton" />
      </section>
    );

  const unreadCount = alerts.filter((alert) => !alert.readAt).length;
  const shown = filter === 'new' ? alerts.filter((alert) => !alert.readAt) : alerts;
  const groups = groupByDay(t, shown, now);

  return (
    <section className="panel al-page" aria-labelledby="alerts-title">
      <header className="al-head">
        <div>
          <h2 id="alerts-title">{t('alertsTitle')}</h2>
          <p className={unreadCount ? 'al-status has-new' : 'al-status'} role="status">
            {unreadCount ? t('alertsNew', { n: unreadCount }) : t('alertsCaughtUp')}
          </p>
        </div>
        {unreadCount > 0 && (
          <button type="button" className="secondary" onClick={() => markRead({ all: true })}>
            <Icon name="check" size={18} />
            {t('markAllRead')}
          </button>
        )}
      </header>

      {alerts.length > 0 && (
        <div className="segmented al-filter" role="group" aria-label={t('alertsTitle')}>
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            {t('alertsFilterAll')}
            <span className="al-count">{alerts.length}</span>
          </button>
          <button type="button" aria-pressed={filter === 'new'} onClick={() => setFilter('new')}>
            {t('alertsFilterNew')}
            {unreadCount > 0 && <span className="al-count new">{unreadCount}</span>}
          </button>
        </div>
      )}

      {!alerts.length && <Empty icon="bell" title={t('alertsEmpty')} text={t('alertsEmptyHint')} />}
      {alerts.length > 0 && !shown.length && <Empty icon="check" title={t('alertsNoneNew')} />}

      {groups.map((group) => (
        <section key={group.key} className="al-day" aria-label={group.label}>
          <h3>{group.label}</h3>
          <ul className="al-list">
            {group.alerts.map((alert) => (
              <AlertRow
                key={alert._id}
                t={t}
                alert={alert}
                now={now}
                onOpen={(a) => !a.readAt && markRead({ ids: [a._id] })}
                onMarkRead={(ids) => markRead({ ids })}
              />
            ))}
          </ul>
        </section>
      ))}

      {alerts.length > 0 && <p className="hint al-foot">{t('alertsIntro')}</p>}
    </section>
  );
}
