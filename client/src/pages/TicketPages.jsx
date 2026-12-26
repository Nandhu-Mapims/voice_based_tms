// The employee's own tickets and the work queue (the departments' staff and admins).
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDate } from '../api.js';
import { Icon } from '../icons.jsx';
import { PriorityBadge, REASON_TEXT } from '../routing.jsx';
import { errorText, StatusBadge } from './common.jsx';

// Work-queue views. Counts come from /tickets/queue-summary. The main ones are lanes at the top;
// the rest are under "More views".
const LANES = [
  { id: 'unpicked', label: 'Not picked', hint: 'Waiting for someone to pick it up', icon: 'inbox' },
  { id: 'mine', label: 'Mine', hint: 'Picked up by you', icon: 'user' },
  { id: 'overdue', label: 'Overdue', hint: 'Past a target', icon: 'clock', danger: true },
  { id: 'transfers', label: 'Transfers', hint: 'Waiting to be accepted', icon: 'route' },
  { id: 'triage', label: 'Triage', hint: 'No department yet', icon: 'alert', adminOnly: true },
  { id: 'open', label: 'All open', hint: 'Everything not closed', icon: 'list' },
];
const MORE_VIEWS = [
  { id: 'new', label: 'New (assigned, not started)' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'waiting', label: 'Waiting for employee' },
  { id: 'resolved', label: 'Resolved, awaiting confirmation' },
  { id: 'team', label: 'Picked up by anyone' },
  { id: 'escalated', label: 'Escalated' },
  { id: 'closed', label: 'Closed' },
  { id: 'all', label: 'All' },
];
const EMPTY_TEXT = {
  unpicked: 'Nothing is waiting to be picked up.',
  mine: 'You have no tickets in hand. Pick one up from "Not picked".',
  overdue: 'Nothing is overdue.',
  transfers: 'No transfers are waiting.',
  triage: 'No tickets are waiting for a department.',
};
const SORTS = [
  { id: 'default', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'due', label: 'Due soonest' },
  { id: 'priority', label: 'Priority' },
];
const PRIORITY_RANK = { URGENT: 0, HIGH: 1, NORMAL: 2 };
const REFRESH_MS = 60 * 1000;

const WORKING = ['ASSIGNED', 'IN_PROGRESS', 'INFO_REQUESTED'];

/** Overdue / escalated / paused markers for the people handling the ticket. */
export function SlaBadges({ sla }) {
  if (!sla) return null;
  return (
    <>
      {(sla.responseOverdue || sla.resolutionOverdue) && (
        <span className="badge overdue">Overdue</span>
      )}
      {sla.escalationLevel > 0 && (
        <span className="badge escalated">Escalated L{sla.escalationLevel}</span>
      )}
      {sla.paused && <span className="badge paused">Clock paused</span>}
    </>
  );
}

function useLoad(api, path, version) {
  const [state, setState] = useState({ data: null, error: '', path: '' });
  useEffect(() => {
    let current = true;
    api
      .get(path)
      .then((data) => current && setState({ data, error: '', path, at: Date.now() }))
      .catch((err) => current && setState({ data: null, error: err, path }));
    return () => {
      current = false;
    };
  }, [api, path, version]);
  return state.path === path ? state : { data: null, error: '' };
}

// ---------- My tickets ----------

const CLOSED = ['CLOSED', 'CANCELLED'];
// Waiting for the employee: a question to answer, or a resolution to confirm.
const NEEDS_YOU = ['INFO_REQUESTED', 'RESOLVED'];
const MINE_FILTERS = [
  { id: 'open', label: 'showOpen', test: (s) => !CLOSED.includes(s) },
  { id: 'action', label: 'mineFilterAction', test: (s) => NEEDS_YOU.includes(s) },
  { id: 'closed', label: 'mineFilterClosed', test: (s) => CLOSED.includes(s) },
  { id: 'all', label: 'showAll', test: () => true },
];
// Where a ticket is on its way, for the progress line. Cancelled tickets have none.
const STEPS = ['REPORTED', 'DEPARTMENT', 'WORK', 'RESOLVED', 'CLOSED'];
const STEP_OF = {
  TRIAGE: 0,
  ASSIGNED: 1,
  IN_PROGRESS: 2,
  INFO_REQUESTED: 2,
  RESOLVED: 3,
  CLOSED: 4,
};

/** "3 days ago", "in 2 hours", in the reader's language. */
function ago(t, date, now) {
  const seconds = (new Date(date) - now) / 1000;
  const relative = new Intl.RelativeTimeFormat(t.locale, { numeric: 'auto' });
  for (const [unit, size] of [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ])
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return relative.format(0, 'second');
}

function Progress({ t, status }) {
  const at = STEP_OF[status];
  if (at === undefined) return null;
  return (
    <div className="mt-progress">
      <ol className="mt-steps" aria-label={t('mineProgress')}>
        {STEPS.map((step, i) => {
          const state = i < at || status === 'CLOSED' ? 'done' : i === at ? 'now' : 'todo';
          return (
            <li key={step} className={state}>
              <span className="mt-dot" aria-hidden="true">
                {state === 'done' && <Icon name="check" size={12} />}
              </span>
              <span className="mt-step-label">
                {t(`mineStep_${step}`)}
                {state !== 'todo' && (
                  <span className="sr-only">
                    {' '}
                    ({t(state === 'done' ? 'mineStepDone' : 'mineStepNow')})
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {/* Phones have no room for five labels: only the current step is named, under the line. */}
      <p className="mt-step-caption" aria-hidden="true">
        {t(`mineStep_${STEPS[at]}`)}
      </p>
    </div>
  );
}

function MyTicketRow({ t, ticket, now }) {
  const needsYou = NEEDS_YOU.includes(ticket.status);
  return (
    <li
      className={`mt-item${needsYou ? ' needs-you' : ''}${CLOSED.includes(ticket.status) ? ' finished' : ''}`}
    >
      <a className="mt-link" href={`#/ticket/${ticket._id}`}>
        <span className="mt-top">
          <span className="ticket-number mt-number">{ticket.number}</span>
          <span className="mt-badges">
            <PriorityBadge t={t} priority={ticket.priority} showNormal />
            <StatusBadge t={t} status={ticket.status} />
          </span>
        </span>
        <span className="clamp mt-title">{ticket.description}</span>
        <span className="mt-meta">
          <span>
            <Icon name="building" size={15} />
            {ticket.department?.name ?? t('underReview')}
          </span>
          {ticket.location && (
            <span>
              <Icon name="pin" size={15} />
              {ticket.location}
            </span>
          )}
          <span title={formatDate(ticket.createdAt, t.locale)}>
            <Icon name="calendar" size={15} />
            {t('mineReported', { when: ago(t, ticket.createdAt, now) })}
          </span>
          {ticket.updatedAt && (
            <span title={formatDate(ticket.updatedAt, t.locale)}>
              <Icon name="clock" size={15} />
              {t('mineUpdated', { when: ago(t, ticket.updatedAt, now) })}
            </span>
          )}
          {ticket.serviceStopped === 'YES' && (
            <span className="q-flag stopped">{t('serviceStopped')}</span>
          )}
        </span>
        {needsYou && (
          <span className="mt-action">
            <Icon name={ticket.status === 'RESOLVED' ? 'check' : 'message'} size={16} />
            {t(`mineAction_${ticket.status}`)}
            <Icon name="chevron" size={16} />
          </span>
        )}
        <Progress t={t} status={ticket.status} />
      </a>
    </li>
  );
}

export function MyTicketsPage({ api, user, t }) {
  const storeKey = `mine.filter:${user?.employeeId ?? ''}`;
  const [filter, setFilter] = useState(() => sessionStorage.getItem(storeKey) || 'open');
  const [search, setSearch] = useState('');
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // Every ticket is loaded once, so each filter shows its count.
  const { data: tickets, error, at } = useLoad(api, '/tickets?scope=mine', version);
  const [firstShown] = useState(() => Date.now());
  const now = new Date(at ?? firstShown);

  useEffect(() => {
    sessionStorage.setItem(storeKey, filter);
  }, [storeKey, filter]);

  // Updates arrive while the page is open: reload every minute and when the window is back.
  useEffect(() => {
    const timer = setInterval(reload, REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  const header = (
    <header className="mt-head">
      <div>
        <h2 id="mine-title">{t('mineTitle')}</h2>
        <p>{t('mineIntro')}</p>
      </div>
      <div className="mt-head-actions">
        <button type="button" className="secondary" onClick={reload}>
          <Icon name="refresh" size={18} />
          {t('refresh')}
        </button>
        <a className="button" href="#/new">
          <Icon name="plus" size={18} />
          {t('navNew')}
        </a>
      </div>
    </header>
  );

  if (!tickets && error)
    return (
      <section className="mt-page" aria-labelledby="mine-title">
        {header}
        <div className="q-error" role="alert">
          <p className="error">
            {t('mineLoadFailed')} {errorText(t, error)}
          </p>
          <button type="button" className="secondary" onClick={reload}>
            {t('tryAgain')}
          </button>
        </div>
      </section>
    );
  if (!tickets)
    return (
      <section className="mt-page" aria-labelledby="mine-title" aria-busy="true">
        {header}
        <div className="q-loading">
          <div />
          <div />
        </div>
      </section>
    );

  if (!tickets.length)
    return (
      <section className="mt-page" aria-labelledby="mine-title">
        {header}
        <div className="mt-welcome">
          <span>
            <Icon name="mic" size={28} />
          </span>
          <strong>{t('mineEmptyTitle')}</strong>
          <p>{t('mineEmptyText')}</p>
          <a className="button big" href="#/new">
            <Icon name="plus" size={18} />
            {t('navNew')}
          </a>
        </div>
      </section>
    );

  const waiting = tickets.filter((ticket) => NEEDS_YOU.includes(ticket.status)).length;
  const active = MINE_FILTERS.find((f) => f.id === filter) ?? MINE_FILTERS[0];
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = tickets
    .filter((ticket) => active.test(ticket.status))
    .filter((ticket) => {
      const text = [ticket.number, ticket.description, ticket.location, ticket.department?.name]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return words.every((word) => text.includes(word));
    })
    // What waits for the employee first, then the most recently changed.
    .sort(
      (a, b) =>
        NEEDS_YOU.includes(b.status) - NEEDS_YOU.includes(a.status) ||
        new Date(b.updatedAt ?? b.createdAt) - new Date(a.updatedAt ?? a.createdAt),
    );

  return (
    <section className="mt-page" aria-labelledby="mine-title">
      {header}

      {waiting > 0 && (
        <button
          type="button"
          className="mt-waiting"
          onClick={() => {
            setFilter('action');
            setSearch('');
          }}
        >
          <Icon name="bell" size={18} />
          <strong>{t('mineWaiting', { n: waiting })}</strong>
          <Icon name="chevron" size={18} />
        </button>
      )}

      <div className="mt-toolbar">
        <div className="segmented" role="group" aria-label={t('mineTitle')}>
          {MINE_FILTERS.map((f) => {
            const count = tickets.filter((ticket) => f.test(ticket.status)).length;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {t(f.label)}
                <span className={`al-count${f.id === 'action' && count ? ' new' : ''}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <label className="q-search mt-search">
          <Icon name="search" size={18} />
          <span className="sr-only">{t('mineSearch')}</span>
          <input
            type="search"
            value={search}
            placeholder={t('mineSearch')}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      {shown.length === 0 ? (
        <div className="q-empty">
          <span>
            <Icon name={words.length ? 'search' : 'check'} size={24} />
          </span>
          <strong>{words.length ? t('mineNoMatch') : t(`mineNone_${active.id}`)}</strong>
          {words.length > 0 && (
            <button type="button" className="secondary" onClick={() => setSearch('')}>
              {t('mineClearSearch')}
            </button>
          )}
        </div>
      ) : (
        <ul className="mt-list">
          {shown.map((ticket) => (
            <MyTicketRow key={ticket._id} t={t} ticket={ticket} now={now} />
          ))}
        </ul>
      )}
      {tickets.length >= 200 && <p className="hint">{t('mineLatest')}</p>}
    </section>
  );
}

// ---------- Work queue ----------

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** "45 min", "5 h", "3 days". */
function span(ms) {
  const minutes = Math.max(1, Math.round(Math.abs(ms) / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** "5 min ago", "3 h ago", "4 Dec". */
function age(date, now) {
  const ms = now - new Date(date);
  if (ms < 48 * HOUR) return `${span(ms)} ago`;
  return new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

const dueTime = (ticket) => {
  const sla = ticket.slaState;
  const at = sla && (sla.firstResponseAt ? sla.resolutionDueAt : sla.responseDueAt);
  return at ? new Date(at).getTime() : Infinity;
};

const SORTERS = {
  oldest: (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
  due: (a, b) => dueTime(a) - dueTime(b),
  priority: (a, b) =>
    (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) ||
    new Date(b.createdAt) - new Date(a.createdAt),
};

function matches(ticket, words) {
  if (!words.length) return true;
  const text = [
    ticket.number,
    ticket.description,
    ticket.location,
    ticket.department?.name,
    ticket.requester?.name,
    ticket.requester?.employeeId,
    ticket.assignee?.name,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/** "Overdue 20 days" / "Due in 45 min" / "Due 5 Dec, 4:00 pm", and which target it is. */
// "24 Dec, 7:40 pm": short enough for one line on a phone.
const shortDate = (date) =>
  new Date(date).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

function dueOf(ticket, now) {
  const sla = ticket.slaState;
  if (!sla || sla.paused || !['ASSIGNED', 'IN_PROGRESS'].includes(ticket.status)) return null;
  const respond = !sla.firstResponseAt;
  const at = respond ? sla.responseDueAt : sla.resolutionDueAt;
  if (!at) return null;
  const left = new Date(at) - now;
  const what = respond ? 'Response' : 'Resolution';
  if (left < 0) return { tone: 'bad', what, text: `Overdue ${span(left)}`, at };
  if (left < 2 * HOUR) return { tone: 'soon', what, text: `Due in ${span(left)}`, at };
  return { tone: 'ok', what, text: `Due ${shortDate(at)}`, at };
}

function QueueRow({ t, ticket, now, canPickUp, picking, onPickUp }) {
  const sla = ticket.slaState;
  const due = dueOf(ticket, now);
  const unpicked = !ticket.assignee && WORKING.includes(ticket.status);
  const priority = (ticket.priority ?? 'NORMAL').toLowerCase();
  // The card's edge: how pressing it is (late, nearly late, urgent, high).
  const tone =
    due?.tone === 'bad' || priority === 'urgent'
      ? 'bad'
      : due?.tone === 'soon' || priority === 'high'
        ? 'soon'
        : 'calm';
  const flags = [
    <PriorityBadge key="priority" priority={ticket.priority ?? 'NORMAL'} showNormal />,
    sla?.escalationLevel > 0 && (
      <span key="escalated" className="q-flag escalated">
        Escalated L{sla.escalationLevel}
      </span>
    ),
    ticket.serviceStopped === 'YES' && (
      <span key="stopped" className="q-flag stopped">
        Service stopped
      </span>
    ),
    ticket.restricted && (
      <span key="restricted" className="q-flag">
        Restricted
      </span>
    ),
    ticket.transfer?.status === 'PENDING' && (
      <span key="transfer" className="q-flag">
        Transfer → {ticket.transfer.toDepartment?.name}
      </span>
    ),
    sla?.paused && (
      <span key="paused" className="q-flag">
        Clock paused
      </span>
    ),
  ].filter(Boolean);
  return (
    <li className={`q-item tone-${tone}`}>
      <a className="q-link" href={`#/ticket/${ticket._id}`}>
        <span className="q-top">
          <span className="ticket-number q-number">{ticket.number}</span>
          <span className="q-state">
            {unpicked && ticket.status === 'ASSIGNED' ? (
              <span className="badge unpicked">Not picked</span>
            ) : (
              <StatusBadge t={t} status={ticket.status} staff />
            )}
          </span>
        </span>
        <span className="clamp q-title">{ticket.description}</span>
        <span className="q-meta">
          <span>
            <Icon name="building" size={15} />
            {ticket.department?.name ?? 'No department yet'}
          </span>
          {ticket.location && (
            <span>
              <Icon name="pin" size={15} />
              {ticket.location}
            </span>
          )}
          {ticket.requester && (
            <span>
              <Icon name="user" size={15} />
              {ticket.requester.name}
            </span>
          )}
          {ticket.assignee && (
            <span className="q-with">
              <Icon name="check" size={15} />
              With {ticket.assignee.name}
            </span>
          )}
          <span title={formatDate(ticket.createdAt, t.locale)}>
            <Icon name="calendar" size={15} />
            {age(ticket.createdAt, now)}
          </span>
        </span>
        {ticket.status === 'TRIAGE' && ticket.routingDetail?.reason && (
          <small className="triage-reason">{REASON_TEXT[ticket.routingDetail.reason]}</small>
        )}
      </a>
      {(flags.length > 0 || due || canPickUp) && (
        <div className="q-foot">
          {flags.length > 0 && <span className="q-flags">{flags}</span>}
          {due && (
            <span
              className={`q-due ${due.tone}`}
              title={`${due.what} target: ${formatDate(due.at, t.locale)}`}
            >
              <Icon name={due.tone === 'bad' ? 'alert' : 'clock'} size={15} />
              <span>
                {due.text}
                <span className="q-due-what"> · {due.what.toLowerCase()}</span>
              </span>
            </span>
          )}
          {canPickUp && (
            <button
              type="button"
              className="q-pick"
              disabled={picking}
              onClick={() => onPickUp(ticket)}
            >
              {picking ? 'Picking up…' : 'Pick up'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function loadQueueState(key, isAdmin) {
  const fallback = { view: isAdmin ? 'open' : 'unpicked', sort: 'default', department: '' };
  try {
    return { ...fallback, ...JSON.parse(sessionStorage.getItem(key)) };
  } catch {
    return fallback;
  }
}

export function QueuePage({ api, user, t, notify }) {
  const isAdmin = user.role === 'ADMIN';
  const storeKey = `queue.view:${user.employeeId}`;
  // Admins oversee everything; the departments' staff start with what is waiting to be picked.
  const [state, setState] = useState(() => loadQueueState(storeKey, isAdmin));
  const { view, sort, department } = state;
  const set = (patch) => setState((current) => ({ ...current, ...patch }));
  const [search, setSearch] = useState('');
  const [departments, setDepartments] = useState([]);
  const [version, setVersion] = useState(0);
  const [picking, setPicking] = useState('');
  const [picked, setPicked] = useState(null);
  const lanesRef = useRef(null);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const query = `/tickets?scope=queue&view=${view}${department ? `&department=${department}` : ''}`;
  const { data: tickets, error, at } = useLoad(api, query, version);
  const { data: counts } = useLoad(api, '/tickets/queue-summary', version);
  // "Updated" time and the due countdowns: as of the last load.
  const [firstShown] = useState(() => Date.now());
  const loadedAt = new Date(at ?? firstShown);

  useEffect(() => {
    sessionStorage.setItem(storeKey, JSON.stringify(state));
  }, [storeKey, state]);

  // On a phone the lanes are one row to swipe: keep the chosen one in sight.
  useEffect(() => {
    lanesRef.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view]);

  // The queue changes while it is open: reload every minute and when the window is back in view.
  useEffect(() => {
    const timer = setInterval(reload, REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .get('/departments?receiving=true')
      .then(setDepartments)
      .catch(() => {});
  }, [api, isAdmin]);

  async function pickUp(ticket) {
    setPicking(ticket._id);
    setPicked(null);
    try {
      await api.post(`/tickets/${ticket._id}/actions`, { action: 'TAKE' });
      setPicked({ id: ticket._id, number: ticket.number });
      reload();
    } catch (err) {
      notify(errorText(t, err));
      reload();
    } finally {
      setPicking('');
    }
  }

  const lanes = LANES.filter((lane) => !lane.adminOnly || isAdmin);
  const inMore = MORE_VIEWS.some((v) => v.id === view);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = tickets
    ? tickets.filter((ticket) => matches(ticket, words)).sort(SORTERS[sort] ?? (() => 0))
    : null;
  const viewLabel =
    lanes.find((lane) => lane.id === view)?.label ??
    MORE_VIEWS.find((v) => v.id === view)?.label ??
    view;
  // Staff pick up their department's waiting tickets here; admins start work from the ticket.
  const canPickUp = (ticket) =>
    !isAdmin &&
    !ticket.assignee &&
    WORKING.includes(ticket.status) &&
    ticket.transfer?.status !== 'PENDING';

  return (
    <section className="q-page" aria-labelledby="queue-title">
      <header className="q-head">
        <div>
          <h2 id="queue-title">{t('navQueue')}</h2>
          <p>
            {isAdmin ? 'All departments' : 'Your departments'} ·{' '}
            <span className="nowrap">
              Updated {loadedAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
            </span>
          </p>
        </div>
        <button
          type="button"
          className="secondary q-refresh"
          onClick={reload}
          aria-label={t('refresh')}
        >
          <Icon name="refresh" size={18} />
          <span>{t('refresh')}</span>
        </button>
      </header>

      <div className="q-lanes" role="group" aria-label="Queue view" ref={lanesRef}>
        {lanes.map((lane) => {
          const count = counts?.[lane.id];
          const alarm = lane.danger && count > 0;
          return (
            <button
              key={lane.id}
              type="button"
              className={`q-lane${alarm ? ' alarm' : ''}`}
              aria-pressed={view === lane.id}
              onClick={() => set({ view: lane.id })}
            >
              <span className="q-lane-top">
                <Icon name={lane.icon} size={16} />
                {lane.label}
              </span>
              <strong>{count ?? '·'}</strong>
              <small>{lane.hint}</small>
            </button>
          );
        })}
      </div>

      <div className="q-toolbar">
        <label className="q-search">
          <Icon name="search" size={18} />
          <span className="sr-only">Search by ticket number, problem, person or place</span>
          <input
            type="search"
            value={search}
            placeholder="Search tickets"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label className="q-select">
          <span>More views</span>
          <select
            value={inMore ? view : ''}
            onChange={(e) => e.target.value && set({ view: e.target.value })}
          >
            <option value="">Choose…</option>
            {MORE_VIEWS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
                {counts?.[v.id] !== undefined ? ` (${counts[v.id]})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="q-select">
          <span>Sort</span>
          <select value={sort} onChange={(e) => set({ sort: e.target.value })}>
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {isAdmin && (
          <label className="q-select">
            <span>Department</span>
            <select value={department} onChange={(e) => set({ department: e.target.value })}>
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {picked && (
        <p className="q-picked" role="status">
          <Icon name="check" size={18} />
          <span>
            You picked up <strong className="ticket-number">{picked.number}</strong>. Work has
            started.
          </span>
          <a href={`#/ticket/${picked.id}`}>Open it</a>
        </p>
      )}

      {error && (
        <div className="q-error" role="alert">
          <p className="error">{errorText(t, error)}</p>
          <button type="button" className="secondary" onClick={reload}>
            Try again
          </button>
        </div>
      )}

      {!error && shown === null && (
        <div className="q-loading" aria-busy="true">
          <div />
          <div />
          <div />
        </div>
      )}

      {shown && (
        <>
          <p className="q-count">
            <strong>{viewLabel}</strong> ·{' '}
            {words.length
              ? `${shown.length} of ${tickets.length} match “${search.trim()}”`
              : `${tickets.length} ticket${tickets.length === 1 ? '' : 's'}`}
            {tickets.length >= 200 && ' (the latest 200)'}
          </p>
          {shown.length === 0 ? (
            <div className="q-empty">
              <span>
                <Icon name={words.length ? 'search' : 'check'} size={24} />
              </span>
              <strong>
                {words.length
                  ? 'No ticket in this list matches your search.'
                  : (EMPTY_TEXT[view] ?? t('noTickets'))}
              </strong>
              {words.length > 0 && (
                <button type="button" className="secondary" onClick={() => setSearch('')}>
                  Clear search
                </button>
              )}
            </div>
          ) : (
            <ul className="q-list">
              {shown.map((ticket) => (
                <QueueRow
                  key={ticket._id}
                  t={t}
                  ticket={ticket}
                  now={loadedAt}
                  canPickUp={canPickUp(ticket)}
                  picking={picking === ticket._id}
                  onPickUp={pickUp}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
