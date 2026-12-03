// Employee ticket list and ticket detail, plus the HoD/admin work queue.
import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { Candidates, PriorityBadge, PRIORITY_LABELS, REASON_TEXT } from '../routing.jsx';
import { acceptFiles, errorText, FILE_ACCEPT, fileForm, StatusBadge } from './common.jsx';

const QUEUE_FILTERS = ['open', 'TRIAGE', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', ''];
const STAFF_ACTION_LABELS = { IN_PROGRESS: 'Start work', RESOLVED: 'Mark resolved' };

function TicketCard({ t, ticket, showRequester }) {
  return (
    <li>
      <a className="ticket-card" href={`#/ticket/${ticket._id}`}>
        <span className="row">
          <strong>{ticket.number}</strong>
          <span className="badges">
            <PriorityBadge priority={ticket.priority} />
            <StatusBadge t={t} status={ticket.status} />
          </span>
        </span>
        <span className="clamp">{ticket.description}</span>
        <small>
          {ticket.department?.name ?? t('underReview')} · {formatDate(ticket.createdAt, t.locale)}
          {showRequester && ticket.requester && ` · ${ticket.requester.name}`}
          {ticket.serviceStopped === 'YES' && ` · ${t('stopped')} ${t('YES')}`}
        </small>
        {ticket.status === 'TRIAGE' && ticket.routingDetail?.reason && (
          <small className="triage-reason">{REASON_TEXT[ticket.routingDetail.reason]}</small>
        )}
      </a>
    </li>
  );
}

function useTickets(api, query, version) {
  const [state, setState] = useState({ tickets: null, error: '', query: '' });
  useEffect(() => {
    let current = true;
    api
      .get(`/tickets?${query}`)
      .then((tickets) => current && setState({ tickets, error: '', query }))
      .catch((err) => current && setState({ tickets: [], error: err, query }));
    return () => {
      current = false;
    };
  }, [api, query, version]);
  return state.query === query ? state : { tickets: null, error: '' };
}

export function MyTicketsPage({ api, t }) {
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [version, setVersion] = useState(0);
  const { tickets, error } = useTickets(
    api,
    `scope=mine${onlyOpen ? '&status=open' : ''}`,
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
      {error && (
        <p className="error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      {tickets === null && <p>…</p>}
      {tickets?.length === 0 && !error && (
        <p>
          {t('noTickets')} <a href="#/new">{t('navNew')}</a>
        </p>
      )}
      <ul className="ticket-list">
        {tickets?.map((ticket) => (
          <TicketCard key={ticket._id} t={t} ticket={ticket} />
        ))}
      </ul>
    </section>
  );
}

export function QueuePage({ api, user, t }) {
  const [status, setStatus] = useState('open');
  const [version, setVersion] = useState(0);
  const { tickets, error } = useTickets(
    api,
    `scope=queue${status ? `&status=${status}` : ''}`,
    version,
  );
  return (
    <section className="panel" aria-labelledby="queue-title">
      <div className="row">
        <h2 id="queue-title">
          {t('navQueue')}
          {user.role === 'ADMIN' && <small> · all departments</small>}
        </h2>
        <button type="button" className="secondary" onClick={() => setVersion((v) => v + 1)}>
          {t('refresh')}
        </button>
      </div>
      <label className="narrow">
        Status
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {QUEUE_FILTERS.map((value) => (
            <option key={value} value={value}>
              {value === 'open' ? 'Open (all stages)' : value ? t(`status_${value}`) : 'All'}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p className="error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      {tickets?.length === 0 && !error && <p>{t('noTickets')}</p>}
      <ul className="ticket-list">
        {tickets?.map((ticket) => (
          <TicketCard key={ticket._id} t={t} ticket={ticket} showRequester />
        ))}
      </ul>
    </section>
  );
}

function Attachment({ api, ticketId, file }) {
  const path = `/tickets/${ticketId}/attachments/${file.fileId}`;
  const isImage = file.contentType.startsWith('image/');
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!isImage) return undefined;
    let objectUrl;
    let current = true;
    api
      .blob(path)
      .then((blob) => {
        if (!current) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, path, isImage]);

  if (isImage && url)
    return (
      <a href={url} target="_blank" rel="noreferrer" className="thumb">
        <img src={url} alt={file.name} />
        <span>{file.name}</span>
      </a>
    );
  return (
    <button type="button" className="link" onClick={() => api.download(path, file.name)}>
      {file.name}
    </button>
  );
}

function RouteTicket({ api, ticket, onDone, setError }) {
  const [departments, setDepartments] = useState([]);
  const [departmentId, setDepartmentId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api
      .get('/departments?receiving=true')
      .then((list) => setDepartments(list.filter((d) => d.hod?.active || d.backupHod?.active)))
      .catch(() => {});
  }, [api]);

  const suggestion = ticket.routingInfo?.suggestion;
  const canAccept =
    ticket.status === 'TRIAGE' &&
    suggestion &&
    departments.some((d) => d._id === suggestion.department._id);
  // Moving an automatic assignment is an override and needs a reason.
  const override = ticket.routing === 'AUTO' && ticket.status === 'ASSIGNED';

  async function route(body) {
    setBusy(true);
    setError('');
    try {
      await api.patch(`/tickets/${ticket._id}/route`, body);
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="route-box">
      {canAccept && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            route({
              departmentId: suggestion.department._id,
              categoryId: suggestion.category?._id,
            })
          }
        >
          Accept suggestion: {suggestion.department.name}
        </button>
      )}
      <form
        className="inline"
        onSubmit={(event) => {
          event.preventDefault();
          route({ departmentId, reason: reason || undefined });
        }}
      >
        <label>
          {ticket.status === 'TRIAGE' ? 'Assign to department' : 'Send to another department'}
          <select required value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">Choose…</option>
            {departments
              .filter((d) => d._id !== ticket.department?._id)
              .map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          {override ? 'Reason for changing the automatic assignment' : 'Reason (optional)'}
          <input
            required={override}
            minLength={override ? 3 : undefined}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button className="secondary" disabled={busy}>
          {ticket.status === 'TRIAGE' ? 'Assign' : 'Move'}
        </button>
      </form>
    </div>
  );
}

/** Why the ticket went where it did: shown to the people handling it. */
function RoutingExplanation({ info }) {
  if (!info) return null;
  return (
    <details className="routing-info" open={info.decision === 'TRIAGE'}>
      <summary>How this ticket was routed</summary>
      <dl className="facts">
        <dt>Decision</dt>
        <dd>
          {info.decision === 'AUTO' ? 'Assigned automatically' : 'Sent to triage'}
          {info.reason && ` — ${REASON_TEXT[info.reason] ?? info.reason}`}
        </dd>
        {info.suggestion && (
          <>
            <dt>Suggested</dt>
            <dd>
              {info.suggestion.department.name}
              {info.suggestion.category && ` · ${info.suggestion.category.name}`}
              {info.suggestion.source === 'CLASSIFIER' && ' (AI classifier — please check)'}
            </dd>
          </>
        )}
        {info.location.length > 0 && (
          <>
            <dt>Place mentioned</dt>
            <dd>{info.location.join(', ')}</dd>
          </>
        )}
        {info.priorityReasons.length > 0 && (
          <>
            <dt>Priority because</dt>
            <dd>{info.priorityReasons.join('; ')}</dd>
          </>
        )}
        {info.classifier && (
          <>
            <dt>Classifier</dt>
            <dd>
              {info.classifier.valid
                ? `${info.classifier.categoryCode} (${info.classifier.departmentCode})`
                : `Answer not used: ${info.classifier.problem}`}
              {info.classifier.confidence != null && `, confidence ${info.classifier.confidence}`}
              {info.classifier.rationale && ` — ${info.classifier.rationale}`}
            </dd>
          </>
        )}
        {info.overridden && (
          <>
            <dt>Override</dt>
            <dd>An admin moved this automatic assignment.</dd>
          </>
        )}
        {info.review && (
          <>
            <dt>Review</dt>
            <dd>
              {info.review.verdict === 'CORRECT' && 'Routing confirmed'}
              {info.review.verdict === 'WRONG' && `Should have gone to ${info.review.department}`}
              {!info.review.verdict && `Right department: ${info.review.department}`}
              {info.review.by && ` · ${info.review.by}`}
              {info.review.note && ` — ${info.review.note}`}
            </dd>
          </>
        )}
        <dt>Rules version</dt>
        <dd>{info.rulesetVersion ?? '—'}</dd>
      </dl>
      <h4>Candidates</h4>
      <Candidates candidates={info.candidates} />
    </details>
  );
}

export function TicketDetailPage({ api, user, t, id }) {
  const [ticket, setTicket] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    api
      .get(`/tickets/${id}`)
      .then(setTicket)
      .catch((err) => setError(errorText(t, err)));
  }, [api, id, t, version]);

  async function act(action) {
    setBusy(true);
    setError('');
    try {
      await action();
      setVersion((v) => v + 1);
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  function addFiles(event) {
    const { accepted, rejected } = acceptFiles([...event.target.files], ticket.attachments.length);
    event.target.value = '';
    if (rejected.length) setError(rejected.map((name) => t('fileRejected', { name })).join(' '));
    if (accepted.length)
      act(async () => {
        for (const file of accepted)
          await api.post(`/tickets/${ticket._id}/attachments`, fileForm(file));
      });
  }

  const isMine = ticket?.requester?._id === user.id;
  const back = isMine || user.role === 'EMPLOYEE' ? '#/mine' : '#/queue';
  if (!ticket)
    return (
      <section className="panel">
        <a href={back}>← {t('back')}</a>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : (
          <p>…</p>
        )}
      </section>
    );

  return (
    <section className="panel" aria-labelledby="ticket-title">
      <a href={back}>← {t('back')}</a>
      <div className="row">
        <h2 id="ticket-title" className="ticket-number">
          {ticket.number}
        </h2>
        <span className="badges">
          <PriorityBadge priority={ticket.priority} />
          <StatusBadge t={t} status={ticket.status} />
        </span>
      </div>

      {ticket.canClose && (
        <div className="callout">
          <p>{t('confirmFixedHint')}</p>
          <button
            className="big"
            disabled={busy}
            onClick={() =>
              act(() => api.patch(`/tickets/${ticket._id}/status`, { status: 'CLOSED' }))
            }
          >
            {t('confirmFixed')}
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <h3>{t('description')}</h3>
      <p className="description">{ticket.description}</p>
      <dl className="facts">
        <dt>{t('department')}</dt>
        <dd>
          {ticket.department?.name ?? t('underReview')}
          {ticket.category && ` · ${ticket.category.name}`}
        </dd>
        {ticket.department?.serviceHours && (
          <>
            <dt>{t('serviceHoursLabel')}</dt>
            <dd>{ticket.department.serviceHours}</dd>
          </>
        )}
        <dt>{t('location')}</dt>
        <dd>{ticket.location ?? '—'}</dd>
        <dt>{t('when')}</dt>
        <dd>{ticket.startedWhen ? t(ticket.startedWhen) : '—'}</dd>
        <dt>{t('stopped')}</dt>
        <dd>{ticket.serviceStopped ? t(ticket.serviceStopped) : '—'}</dd>
        <dt>{t('raisedBy')}</dt>
        <dd>
          {ticket.requester.name} ({ticket.requester.employeeId}
          {ticket.requester.department && `, ${ticket.requester.department}`})
        </dd>
        <dt>{t('raised')}</dt>
        <dd>{formatDate(ticket.createdAt, t.locale)}</dd>
        {ticket.priority && (
          <>
            <dt>Priority</dt>
            <dd>{PRIORITY_LABELS[ticket.priority]}</dd>
          </>
        )}
      </dl>
      <RoutingExplanation info={ticket.routingInfo} />

      {(ticket.staffActions.length > 0 || ticket.canRoute) && (
        <div className="actions">
          {ticket.staffActions.map((status) => (
            <button
              key={status}
              disabled={busy}
              onClick={() => act(() => api.patch(`/tickets/${ticket._id}/status`, { status }))}
            >
              {STAFF_ACTION_LABELS[status] ?? status}
            </button>
          ))}
          {ticket.canRoute && (
            <RouteTicket
              api={api}
              ticket={ticket}
              setError={setError}
              onDone={() => setVersion((v) => v + 1)}
            />
          )}
        </div>
      )}

      <h3>{t('files')}</h3>
      {ticket.attachments.length === 0 && <p>—</p>}
      <div className="attachments">
        {ticket.attachments.map((file) => (
          <Attachment key={file.fileId} api={api} ticketId={ticket._id} file={file} />
        ))}
      </div>
      {ticket.canAttach && (
        <label className="narrow">
          {t('addFile')}
          <input type="file" accept={FILE_ACCEPT} disabled={busy} onChange={addFiles} />
        </label>
      )}

      <h3>{t('history')}</h3>
      <ol className="timeline">
        {ticket.events.map((event, index) => (
          // Events are append-only, so their position is a stable key.
          // eslint-disable-next-line @eslint-react/no-array-index-key
          <li key={index}>
            <strong>{t(`event_${event.action}`)}</strong>
            <small>
              {' '}
              · {formatDate(event.at, t.locale)}
              {event.by && ` · ${event.by}`}
            </small>
            {event.note && <div>{event.note}</div>}
          </li>
        ))}
      </ol>
    </section>
  );
}
