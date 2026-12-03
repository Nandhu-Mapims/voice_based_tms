// The employee's own tickets and the work queue (HoDs, delegated staff and admins).
import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { PriorityBadge, REASON_TEXT } from '../routing.jsx';
import { errorText, StatusBadge } from './common.jsx';

// Work-queue views, in the order shown. Counts come from /tickets/queue-summary.
const QUEUE_VIEWS = [
  { id: 'new', label: 'New' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'waiting', label: 'Waiting for employee' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'team', label: 'Delegated' },
  { id: 'transfers', label: 'Transfers' },
  { id: 'escalated', label: 'Escalated' },
  { id: 'triage', label: 'Triage', adminOnly: true },
  { id: 'open', label: 'All open' },
  { id: 'closed', label: 'Closed' },
  { id: 'all', label: 'All' },
];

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

function TicketCard({ t, ticket, staff }) {
  const sla = ticket.slaState;
  const due = sla && !sla.paused && ['ASSIGNED', 'IN_PROGRESS'].includes(ticket.status);
  return (
    <li>
      <a className="ticket-card" href={`#/ticket/${ticket._id}`}>
        <span className="row">
          <strong>{ticket.number}</strong>
          <span className="badges">
            {ticket.restricted && staff && <span className="badge restricted">Restricted</span>}
            {ticket.transfer?.status === 'PENDING' && (
              <span className="badge transfer">
                Transfer → {ticket.transfer.toDepartment?.name}
              </span>
            )}
            <SlaBadges sla={sla} />
            <PriorityBadge priority={ticket.priority} />
            <StatusBadge t={t} status={ticket.status} staff={staff} />
          </span>
        </span>
        <span className="clamp">{ticket.description}</span>
        <small>
          {ticket.department?.name ?? t('underReview')} · {formatDate(ticket.createdAt, t.locale)}
          {staff && ticket.requester && ` · ${ticket.requester.name}`}
          {staff && ticket.assignee && ` · with ${ticket.assignee.name}`}
          {ticket.serviceStopped === 'YES' && ` · ${t('stopped')} ${t('YES')}`}
        </small>
        {due && (
          <small>
            {sla.firstResponseAt
              ? `Resolve by ${formatDate(sla.resolutionDueAt, t.locale)}`
              : `Respond by ${formatDate(sla.responseDueAt, t.locale)}`}
          </small>
        )}
        {ticket.status === 'TRIAGE' && ticket.routingDetail?.reason && (
          <small className="triage-reason">{REASON_TEXT[ticket.routingDetail.reason]}</small>
        )}
      </a>
    </li>
  );
}

function useLoad(api, path, version) {
  const [state, setState] = useState({ data: null, error: '', path: '' });
  useEffect(() => {
    let current = true;
    api
      .get(path)
      .then((data) => current && setState({ data, error: '', path }))
      .catch((err) => current && setState({ data: null, error: err, path }));
    return () => {
      current = false;
    };
  }, [api, path, version]);
  return state.path === path ? state : { data: null, error: '' };
}

function TicketList({ t, tickets, error, staff, empty }) {
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      {tickets === null && !error && <p>…</p>}
      {tickets?.length === 0 && empty}
      <ul className="ticket-list">
        {tickets?.map((ticket) => (
          <TicketCard key={ticket._id} t={t} ticket={ticket} staff={staff} />
        ))}
      </ul>
    </>
  );
}

export function MyTicketsPage({ api, t }) {
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [version, setVersion] = useState(0);
  const { data, error } = useLoad(
    api,
    `/tickets?scope=mine${onlyOpen ? '&status=open' : ''}`,
    version,
  );
  return (
    <section className="panel" aria-labelledby="mine-title">
      <div className="row">
        <h2 id="mine-title">{t('mineTitle')}</h2>
        <button type="button" className="secondary" onClick={() => setVersion((v) => v + 1)}>
          {t('refresh')}
        </button>
      </div>
      <div className="language" role="group" aria-label={t('mineTitle')}>
        <button
          type="button"
          className="chip"
          aria-pressed={onlyOpen}
          onClick={() => setOnlyOpen(true)}
        >
          {t('showOpen')}
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={!onlyOpen}
          onClick={() => setOnlyOpen(false)}
        >
          {t('showAll')}
        </button>
      </div>
      <TicketList
        t={t}
        tickets={data}
        error={error}
        empty={
          <p>
            {t('noTickets')} <a href="#/new">{t('navNew')}</a>
          </p>
        }
      />
    </section>
  );
}

export function QueuePage({ api, user, t }) {
  const isAdmin = user.role === 'ADMIN';
  const [view, setView] = useState('open');
  const [department, setDepartment] = useState('');
  const [departments, setDepartments] = useState([]);
  const [version, setVersion] = useState(0);
  const query = `/tickets?scope=queue&view=${view}${department ? `&department=${department}` : ''}`;
  const { data: tickets, error } = useLoad(api, query, version);
  const { data: counts } = useLoad(api, '/tickets/queue-summary', version);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .get('/departments?receiving=true')
      .then(setDepartments)
      .catch(() => {});
  }, [api, isAdmin]);

  return (
    <section className="panel" aria-labelledby="queue-title">
      <div className="row">
        <h2 id="queue-title">
          {t('navQueue')}
          {isAdmin && <small> · all departments</small>}
        </h2>
        <button type="button" className="secondary" onClick={() => setVersion((v) => v + 1)}>
          {t('refresh')}
        </button>
      </div>
      <div className="choices-row" role="group" aria-label="Queue view">
        {QUEUE_VIEWS.filter((v) => !v.adminOnly || isAdmin).map((v) => (
          <button
            key={v.id}
            type="button"
            className={`chip${['overdue', 'escalated'].includes(v.id) && counts?.[v.id] ? ' alert' : ''}`}
            aria-pressed={view === v.id}
            onClick={() => setView(v.id)}
          >
            {v.label}
            {counts?.[v.id] !== undefined && <span className="count">{counts[v.id]}</span>}
          </button>
        ))}
      </div>
      {isAdmin && (
        <label className="narrow">
          Department
          <select value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d._id} value={d._id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <TicketList t={t} tickets={tickets} error={error} staff empty={<p>{t('noTickets')}</p>} />
    </section>
  );
}
