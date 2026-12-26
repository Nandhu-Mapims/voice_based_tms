// One ticket: what it says, its conversation and history, and the actions the server offers this
// person now (ticket.actions). The server enforces every rule; this page only shows the choices.
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { formatDate } from '../api.js';
import { VoicePlayer } from './VoicePlayer.jsx';
import {
  Candidates,
  PriorityBadge,
  PRIORITY_LABELS,
  priorityKey,
  REASON_TEXT,
} from '../routing.jsx';
import { acceptFiles, errorText, FILE_ACCEPT, fileForm, StatusBadge } from './common.jsx';
import { Icon } from '../icons.jsx';
import { SlaBadges } from './TicketPages.jsx';
import { VoiceInput } from './Recorder.jsx';

// { api, t } for the "Speak" control in the page's text boxes.
const VoiceContext = createContext(null);

// Message labels for the department (the employee's own labels are translated in i18n.js).
const STAFF_MESSAGE = {
  REPLY: 'Reply to the employee',
  INFO_REQUEST: 'Question to the employee',
  INFO: 'Information from the employee',
  RESOLUTION: 'Resolution summary',
  NOTE: 'Internal note',
};
// Status changes whose message, written at the same moment, already says what happened.
const SHOWN_BY_MESSAGE = new Set(['INFO_REQUESTED', 'INFO_PROVIDED', 'RESOLVED']);
// Old and new values worth showing on these events (others carry ids or repeat the status).
const SHOW_CHANGE = new Set(['PRIORITY_CHANGED', 'TRANSFER_REQUESTED']);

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

  const name = file.internal ? `${file.name} (internal)` : file.name;
  if (isImage && url)
    return (
      <a href={url} target="_blank" rel="noreferrer" className="thumb">
        <img src={url} alt={file.name} />
        <span>{name}</span>
      </a>
    );
  return (
    <button type="button" className="link" onClick={() => api.download(path, file.name)}>
      {name}
    </button>
  );
}

const CANCEL_BOX = {
  action: 'CANCEL',
  label: 'Cancel ticket',
  className: 'secondary danger-outline',
  box: 'Remarks for the employee (why it is cancelled)',
  button: 'Cancel this ticket',
  danger: true,
};
const WORK_BOXES = [
  {
    action: 'RESOLVE',
    label: 'Resolve, with a summary',
    className: 'success',
    box: 'Resolve, with a summary',
    button: 'Mark resolved',
    rows: 4,
    voice: true,
  },
  CANCEL_BOX,
  {
    action: 'NOTE',
    label: 'Internal note',
    className: 'secondary',
    box: 'Internal note (department only)',
    button: 'Save note',
    voice: true,
  },
];

/**
 * A row of buttons; each opens its own box below the row (one at a time), except `onClick`
 * buttons, which act at once.
 */
function WorkButtons({ items, act, busy, wide }) {
  const [open, setOpen] = useState(null);
  const current = items.find((item) => item.action === open && !item.onClick);
  return (
    <>
      <div className={`actions work-buttons${wide ? ' is-start' : ''}`}>
        {items.map((item) => (
          <button
            key={item.action}
            type="button"
            className={item.className}
            aria-expanded={item.onClick ? undefined : open === item.action}
            disabled={busy}
            onClick={
              item.onClick ?? (() => setOpen((v) => (v === item.action ? null : item.action)))
            }
          >
            {item.label}
          </button>
        ))}
      </div>
      {current && (
        <div className={`work-box${current.danger ? ' cancel-box' : ''}`}>
          <TextAction
            key={current.action}
            label={current.box}
            button={current.button}
            danger={current.danger}
            busy={busy}
            rows={current.rows ?? 2}
            voice={current.voice}
            onSubmit={(text) => act(current.action, { text })}
          />
        </div>
      )}
    </>
  );
}

/** Admin list of departments that can receive tickets now. */
function useReceivingDepartments(api) {
  const [departments, setDepartments] = useState([]);
  useEffect(() => {
    api
      .get('/departments?receiving=true')
      .then((list) => setDepartments(list.filter((d) => d.activeStaff > 0)))
      .catch(() => {});
  }, [api]);
  return departments;
}

/** Admin: send a triage ticket to a department (the suggestion, or another). */
function RouteTicket({ api, ticket, run, busy }) {
  const departments = useReceivingDepartments(api);
  const [departmentId, setDepartmentId] = useState('');
  const [reason, setReason] = useState('');
  const suggestion = ticket.routingInfo?.suggestion;
  const canAccept = suggestion && departments.some((d) => d._id === suggestion.department._id);
  const route = (body) => run(() => api.patch(`/tickets/${ticket._id}/route`, body));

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
          Assign to department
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
          Reason (optional)
          <input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <button className="secondary" disabled={busy}>
          Assign
        </button>
      </form>
    </div>
  );
}

// An English ticket's "translation" is the same text: not worth a second panel.
const letters = (value) => value.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
const sameWords = (a, b) => letters(a) === letters(b);

/** The department's own notes on the ticket (never shown to the employee), newest first. */
function InternalNotes({ ticket, t }) {
  const notes = ticket.messages.filter((m) => m.kind === 'NOTE').reverse();
  return (
    <section className="panel" aria-labelledby="notes-title">
      <h3 id="notes-title" className="panel-title">
        Internal notes
      </h3>
      {notes.length === 0 ? (
        <p className="hint">No internal notes yet.</p>
      ) : (
        <ul className="internal-notes">
          {notes.map((note) => (
            <li key={note._id}>
              <p>{note.body}</p>
              <small>
                {note.by ?? '—'} · {formatDate(note.at, t.locale)}
              </small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Why the ticket went where it did: shown to the people handling it. */
function RoutingExplanation({ info, details }) {
  if (!info) return null;
  return (
    <>
      {info.emergency && (
        <p className="callout emergency-flag" role="note">
          Reported as a possible emergency
          {info.emergency.terms.length > 0 && ` (words: ${info.emergency.terms.join(', ')})`}
          {info.emergency.ai && ' (AI classifier)'}. The employee was told to call first; check that
          someone is on it.
        </p>
      )}
      {details && (
        <details className="routing-info" open={info.decision === 'TRIAGE'}>
          <summary>How this ticket was routed</summary>
          <dl className="facts">
            <dt>Decision</dt>
            <dd>
              {info.decision === 'AUTO' && 'Assigned automatically'}
              {info.decision === 'EMPLOYEE' && 'Sent to the department the employee chose'}
              {info.decision === 'TRIAGE' && 'Sent to triage'}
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
            {info.chosen && (
              <>
                <dt>Employee chose</dt>
                <dd>
                  {info.chosen.department.name}
                  {info.suggestion &&
                    (info.chosen.agreed ? ' (kept the suggestion)' : ' (changed the suggestion)')}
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
                  {info.classifier.confidence != null &&
                    `, confidence ${info.classifier.confidence}`}
                  {info.classifier.rationale && ` — ${info.classifier.rationale}`}
                </dd>
              </>
            )}
            {info.overridden && (
              <>
                <dt>Override</dt>
                <dd>The first assignment was changed by a person.</dd>
              </>
            )}
            {info.review && (
              <>
                <dt>Review</dt>
                <dd>
                  {info.review.verdict === 'CORRECT' && 'Routing confirmed'}
                  {info.review.verdict === 'WRONG' &&
                    `Should have gone to ${info.review.department}`}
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
      )}
    </>
  );
}

/** A text box and a button for one action; the text is required unless `optional`. */
function TextAction({
  label,
  button,
  onSubmit,
  busy,
  optional,
  danger,
  voice,
  rows = 3,
  children,
}) {
  const [text, setText] = useState('');
  const speech = useContext(VoiceContext);
  // A transcript is added to what is already typed, for the writer to check before sending.
  const addSpoken = (spoken) =>
    setText((current) => (current.trim() ? `${current.trim()} ${spoken}` : spoken));
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (await onSubmit(text.trim())) setText('');
      }}
    >
      {children}
      {voice && speech && (
        <VoiceInput api={speech.api} t={speech.t} onText={addSpoken} disabled={busy} />
      )}
      <label>
        {label}
        <textarea
          rows={rows}
          required={!optional}
          minLength={optional ? undefined : 2}
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="actions">
        <button className={danger ? 'danger' : undefined} disabled={busy}>
          {button}
        </button>
      </div>
    </form>
  );
}

function TransferDecision({ ticket, act, busy }) {
  const { transfer } = ticket;
  return (
    <div className="callout">
      <p>
        <strong>
          Transfer requested: {transfer.from ?? '—'} → {transfer.to?.name}
        </strong>
        {transfer.requestedBy && ` by ${transfer.requestedBy}`}
        {transfer.reason && ` — ${transfer.reason}`}
      </p>
      {ticket.actions.includes('TRANSFER_ACCEPT') && (
        <>
          <div className="actions">
            <button disabled={busy} onClick={() => act('TRANSFER_ACCEPT')}>
              Accept: {transfer.to?.name} takes the ticket
            </button>
          </div>
          <TextAction
            label="Reason for declining (the ticket stays where it is)"
            button="Decline transfer"
            busy={busy}
            rows={2}
            onSubmit={(text) => act('TRANSFER_DECLINE', { text })}
          />
        </>
      )}
      {ticket.actions.includes('TRANSFER_WITHDRAW') && (
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={() => act('TRANSFER_WITHDRAW')}>
            Withdraw the request
          </button>
        </div>
      )}
    </div>
  );
}

function SlaFacts({ sla, t }) {
  if (!sla) return null;
  const late = (overdue) => (overdue ? ' — overdue' : '');
  return (
    <>
      <dt>Response due</dt>
      <dd>
        {sla.firstResponseAt
          ? `Answered ${formatDate(sla.firstResponseAt, t.locale)}`
          : `${formatDate(sla.responseDueAt, t.locale)}${late(sla.responseOverdue)}`}
      </dd>
      <dt>Resolution due</dt>
      <dd>
        {formatDate(sla.resolutionDueAt, t.locale)}
        {late(sla.resolutionOverdue)}
        {sla.paused && ' (clock paused while waiting for the employee)'}
      </dd>
      {sla.escalationLevel > 0 && (
        <>
          <dt>Escalation</dt>
          <dd>
            Level {sla.escalationLevel}:{' '}
            {sla.escalationLevel === 1
              ? "the department's staff informed"
              : 'administrators informed'}
          </dd>
        </>
      )}
    </>
  );
}

/**
 * How an event reads in the history. A pick-up names the person (it also starts the work, so
 * the "Work started" recorded with it is folded in); escalations are described by their level,
 * whatever note was stored when they happened.
 */
function eventView(item, t) {
  if (item.action === 'ASSIGNEE_CHANGED') {
    if (!item.to) return { title: t('event_HANDED_BACK'), note: item.note };
    const auto = item.note === `Picked up by ${item.by}`;
    return { title: t('event_PICKED_UP'), note: auto ? null : item.note };
  }
  if (item.action === 'ESCALATED') {
    const level = Number(item.to);
    return {
      title: t('event_ESCALATED_LEVEL', { level }),
      note: t(level >= 2 ? 'escalation_2' : 'escalation_1'),
    };
  }
  return { title: t(`event_${item.action}`), note: item.note };
}

/** Messages and events in time order (records saved together keep the order they were saved). */
function Timeline({ ticket, t, staff }) {
  const messageTimes = new Set(ticket.messages.map((m) => m.at));
  const pickUps = new Set(
    ticket.events.filter((e) => e.action === 'ASSIGNEE_CHANGED' && e.to).map((e) => e.at),
  );
  const items = [
    ...ticket.events
      .map((e, i) => ({ ...e, type: 'event', key: `e${i}`, order: i }))
      .filter((e) => !(SHOWN_BY_MESSAGE.has(e.action) && messageTimes.has(e.at)))
      .filter((e) => !(e.action === 'IN_PROGRESS' && pickUps.has(e.at))),
    ...ticket.messages.map((m, i) => ({
      ...m,
      type: 'message',
      key: m._id,
      order: ticket.events.length + i,
    })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at) || a.order - b.order);
  return (
    <ol className="timeline">
      {items.map((item) =>
        item.type === 'message' ? (
          <li key={item.key} className={`message${item.internal ? ' internal' : ''}`}>
            <strong>{(staff && STAFF_MESSAGE[item.kind]) || t(`msg_${item.kind}`)}</strong>
            <small>
              {' '}
              · {formatDate(item.at, t.locale)}
              {item.by && ` · ${item.by}`}
            </small>
            <div className="description">{item.body}</div>
          </li>
        ) : (
          <TimelineEvent key={item.key} item={item} view={eventView(item, t)} t={t} />
        ),
      )}
    </ol>
  );
}

function TimelineEvent({ item, view, t }) {
  return (
    <li className={item.internal ? 'internal' : undefined}>
      <strong>{view.title}</strong>
      {item.internal && <span className="badge internal-tag">Internal</span>}
      <small>
        {' '}
        · {formatDate(item.at, t.locale)}
        {item.by && ` · ${item.by}`}
      </small>
      {SHOW_CHANGE.has(item.action) && item.from != null && (
        <div>
          {PRIORITY_LABELS[item.from] ?? item.from} → {PRIORITY_LABELS[item.to] ?? item.to}
        </div>
      )}
      {view.note && <div>{view.note}</div>}
    </li>
  );
}

/** Closing the ticket, with an optional 1–5 rating and comment (pilot feedback). */
function ConfirmFix({ t, act, busy }) {
  const [rating, setRating] = useState(null);
  const [comment, setComment] = useState('');
  return (
    <>
      <fieldset className="rating">
        <legend>{t('rateService')}</legend>
        {/* Five stars in a row; the chosen one and those before it are lit. */}
        <div className="stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              className={rating >= n ? 'star lit' : 'star'}
              aria-pressed={rating === n}
              aria-label={t('ratingOf', { n })}
              onClick={() => setRating(rating === n ? null : n)}
            >
              <span aria-hidden="true">★</span>
            </button>
          ))}
        </div>
        <label>
          {t('ratingComment')}
          <textarea
            rows={2}
            maxLength={500}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
      </fieldset>
      <button
        className="big"
        disabled={busy}
        onClick={() =>
          act('CONFIRM', { rating: rating ?? undefined, text: comment.trim() || undefined })
        }
      >
        {t('confirmFixed')}
      </button>
    </>
  );
}

/**
 * What the requester can do: answer a question, confirm the fix (with stars), cancel. Reopening
 * is not offered (user decision, December 2026): a problem that comes back is a new ticket.
 */
function RequesterActions({ ticket, t, act, busy, cancelInWork }) {
  const { actions } = ticket;
  const question = [...ticket.messages].reverse().find((m) => m.kind === 'INFO_REQUEST');
  return (
    <>
      {ticket.status === 'INFO_REQUESTED' && actions.includes('ADD_INFO') && (
        <div className="callout">
          <p>
            <strong>{t('answerTitle')}</strong> {question?.body}
          </p>
          <TextAction
            label={t('yourAnswer')}
            button={t('sendAnswer')}
            busy={busy}
            voice
            onSubmit={(text) => act('ADD_INFO', { text })}
          />
        </div>
      )}
      {actions.includes('CONFIRM') && (
        <div className="callout">
          {ticket.resolution && (
            <p>
              <strong>{t('resolutionLabel')}:</strong> {ticket.resolution.summary}
            </p>
          )}
          <p>{t('confirmFixedHint')}</p>
          {ticket.autoCloseAt && (
            <p>{t('autoCloseAt', { date: formatDate(ticket.autoCloseAt, t.locale) })}</p>
          )}
          <ConfirmFix t={t} act={act} busy={busy} />
        </div>
      )}
      {actions.includes('CANCEL') && !cancelInWork && (
        <details>
          <summary>{t('cancelTicket')}</summary>
          <TextAction
            label={t('cancelReason')}
            button={t('cancelTicket')}
            danger
            busy={busy}
            rows={2}
            onSubmit={(text) => act('CANCEL', { text })}
          />
        </details>
      )}
    </>
  );
}

/**
 * What the department (and admins) can do: start work or cancel a ticket raised by mistake (with
 * a remark for the employee); once started, resolve, cancel or add an internal note; hand back;
 * priority. Replies, questions to the employee and transfers are not offered on this page.
 */
function StaffActions({ ticket, act, busy, isMine }) {
  // Someone handling their own ticket confirms it as the requester; cancelling stays here in the
  // work row (the requester's own cancel is then hidden). No internal note on one's own ticket
  // either: the submitter never sees internal notes. Reopening is not offered on this page.
  const actions = isMine ? ticket.actions.filter((a) => a !== 'NOTE') : ticket.actions;
  const startAction = ['TAKE', 'START'].find((a) => actions.includes(a));
  // Before work starts: start, or cancel a ticket raised by mistake. Then: resolve, cancel, note.
  const buttons = startAction
    ? [{ action: startAction, label: 'Start work', onClick: () => act(startAction) }, CANCEL_BOX]
    : WORK_BOXES;
  const items = buttons.filter((item) => actions.includes(item.action));
  return (
    <div className="work">
      {startAction && startAction === 'TAKE' && (
        <p className="hint">Nobody has started this yet. Start work and it becomes yours.</p>
      )}
      {items.length > 0 && (
        <WorkButtons
          key={startAction ?? 'working'}
          items={items}
          act={act}
          busy={busy}
          wide={Boolean(startAction)}
        />
      )}
      {actions.includes('RELEASE') && (
        <details>
          <summary>Hand back to the department</summary>
          <p>Someone else on the department&apos;s staff can then pick it up.</p>
          <TextAction
            label="Why (optional)"
            button="Hand back"
            busy={busy}
            rows={2}
            optional
            onSubmit={(text) => act('RELEASE', text ? { text } : {})}
          />
        </details>
      )}
    </div>
  );
}

export function TicketDetailPage({ api, user, t, id }) {
  const [ticket, setTicket] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [internalFile, setInternalFile] = useState(false);
  const voiceContext = useMemo(() => ({ api, t }), [api, t]);

  useEffect(() => {
    api
      .get(`/tickets/${id}`)
      .then(setTicket)
      .catch((err) => setError(errorText(t, err)));
  }, [api, id, t, version]);

  /** Runs a request, then reloads the ticket; true when it worked. */
  async function run(request) {
    setBusy(true);
    setError('');
    try {
      await request();
      setVersion((v) => v + 1);
      return true;
    } catch (err) {
      setError(errorText(t, err));
      // Someone else changed the ticket meanwhile: show its current state.
      if (err.status === 409) setVersion((v) => v + 1);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const act = (action, fields = {}) =>
    run(() => api.post(`/tickets/${ticket._id}/actions`, { action, ...fields }));

  function addFiles(event) {
    const { accepted, rejected } = acceptFiles([...event.target.files], 0);
    event.target.value = '';
    if (rejected.length) setError(rejected.map((name) => t('fileRejected', { name })).join(' '));
    if (accepted.length)
      run(async () => {
        for (const file of accepted) {
          const form = fileForm(file);
          if (internalFile) form.append('internal', 'true');
          await api.post(`/tickets/${ticket._id}/attachments`, form);
        }
      });
  }

  const isMine = ticket?.requester?._id === user.id;
  const back = isMine ? '#/mine' : '#/queue';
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

  // Clocks are only sent to the people handling the ticket (the requester sees the priority too).
  const staffView = ticket.sla !== undefined;
  const showWork = staffView && ticket.actions.length > 0;
  // An admin gives a triage ticket its department here; moving an assigned ticket is not
  // offered on this page any more (user decision, December 2026).
  const canRoute = ticket.canRoute && ticket.status === 'TRIAGE';
  // The department's (and admins') page: description with the recording, then the work. The
  // employee's own page keeps its Files card (to add a photo) and the history of replies.
  const deskView = staffView;
  return (
    <VoiceContext.Provider value={voiceContext}>
      <section className="ticket-page" aria-labelledby="ticket-title">
        <div className="page-head">
          <a className="back-link" href={back}>
            <Icon name="back" size={18} />
            {t('back')}
          </a>
          <div className="row">
            <h2 id="ticket-title" className="ticket-number">
              {ticket.number}
            </h2>
            <span className="badges">
              {ticket.restricted && staffView && (
                <span className="badge restricted">Restricted</span>
              )}
              <SlaBadges sla={ticket.sla} />
              <PriorityBadge t={t} priority={ticket.priority} showNormal />
              <StatusBadge t={t} status={ticket.status} staff={staffView && !isMine} />
            </span>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="detail-grid">
          <div className="detail-main">
            {isMine && (
              <RequesterActions
                ticket={ticket}
                t={t}
                act={act}
                busy={busy}
                cancelInWork={showWork}
              />
            )}
            {ticket.transfer?.status === 'PENDING' && (
              <TransferDecision ticket={ticket} act={act} busy={busy} />
            )}

            <section className="panel description-panel" aria-labelledby="description-title">
              <h3 id="description-title" className="panel-title">
                {t('description')}
              </h3>
              {ticket.privacyFlags?.length > 0 && (
                <p className="callout">{t('privacyTicketNote')}</p>
              )}
              {ticket.recordings?.length > 0 ? (
                <VoicePlayer
                  api={api}
                  t={t}
                  ticketId={ticket._id}
                  recordings={ticket.recordings}
                  description={ticket.description}
                />
              ) : (
                <p className="description">{ticket.description}</p>
              )}
              {deskView && ticket.attachments.length > 0 && (
                // The department's page has no Files card: the employee's files are listed here.
                <div className="attachments description-files">
                  {ticket.attachments.map((file) => (
                    <Attachment key={file.fileId} api={api} ticketId={ticket._id} file={file} />
                  ))}
                </div>
              )}
              {ticket.masked && (
                <p>
                  <small>
                    Only the receiving department reads restricted tickets. You can still route this
                    one.
                  </small>
                </p>
              )}
            </section>

            {!deskView && (
              <section className="panel" aria-labelledby="files-title">
                <h3 id="files-title" className="panel-title">
                  {t('files')}
                </h3>
                {ticket.attachments.length === 0 && !ticket.canAttach && <p className="hint">—</p>}
                {ticket.attachments.length > 0 && (
                  <div className="attachments">
                    {ticket.attachments.map((file) => (
                      <Attachment key={file.fileId} api={api} ticketId={ticket._id} file={file} />
                    ))}
                  </div>
                )}
                {ticket.canAttach && (
                  <div className="files-add">
                    <label className="dropzone">
                      <input
                        type="file"
                        className="sr-only"
                        accept={FILE_ACCEPT}
                        disabled={busy}
                        onChange={addFiles}
                      />
                      <span className="dropzone-button">
                        <Icon name="upload" size={20} /> {t('addFile')}
                      </span>
                      <span className="dropzone-note">{t('attachmentsHint')}</span>
                    </label>
                    {ticket.canAttachInternal && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={internalFile}
                          onChange={(e) => setInternalFile(e.target.checked)}
                        />
                        Internal (department only)
                      </label>
                    )}
                  </div>
                )}
              </section>
            )}

            {(showWork || canRoute) && (
              <section className="panel work-panel" aria-labelledby="work-title">
                <h3 id="work-title" className="panel-title">
                  {canRoute && !showWork ? 'Routing' : 'Work on this ticket'}
                </h3>
                <div className="work">
                  {showWork && (
                    <StaffActions ticket={ticket} act={act} busy={busy} isMine={isMine} />
                  )}
                  {canRoute && <RouteTicket api={api} ticket={ticket} run={run} busy={busy} />}
                </div>
              </section>
            )}

            {!deskView && (
              <section className="panel" aria-labelledby="history-title">
                <h3 id="history-title" className="panel-title">
                  {t('history')}
                </h3>
                <Timeline ticket={ticket} t={t} staff={false} />
              </section>
            )}
          </div>

          <aside className="detail-side">
            <section className="panel" aria-labelledby="facts-title">
              <h3 id="facts-title" className="panel-title">
                {t('details')}
              </h3>
              <dl className="facts">
                {ticket.summary && (
                  <>
                    <dt>{t('ticketSummary')}</dt>
                    <dd className="facts-summary" lang="en">
                      {ticket.summary}
                    </dd>
                  </>
                )}
                <dt>{t('department')}</dt>
                <dd>
                  {ticket.department?.name ?? t('underReview')}
                  {ticket.category && ` · ${ticket.category.name}`}
                </dd>
                {ticket.linked?.length > 0 && (
                  <>
                    <dt>{t('linkedTickets')}</dt>
                    <dd>
                      <ul className="linked-tickets">
                        {ticket.linked.map((l) => (
                          <li key={l.number}>
                            {l.department ?? t('underReview')} ·{' '}
                            {l._id ? <a href={`#/ticket/${l._id}`}>{l.number}</a> : l.number}{' '}
                            <StatusBadge t={t} status={l.status} />
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </>
                )}
                {staffView && ticket.department && ticket.status !== 'TRIAGE' && (
                  <>
                    <dt>Picked up by</dt>
                    <dd>{ticket.assignee ? ticket.assignee.name : 'Nobody yet'}</dd>
                  </>
                )}
                {ticket.department?.serviceHours && (
                  <>
                    <dt>{t('serviceHoursLabel')}</dt>
                    <dd>{ticket.department.serviceHours}</dd>
                  </>
                )}
                <dt>{t('location')}</dt>
                <dd>{ticket.location ?? '—'}</dd>
                {ticket.startedWhen && (
                  <>
                    <dt>{t('when')}</dt>
                    <dd>{t(ticket.startedWhen)}</dd>
                  </>
                )}
                {ticket.serviceStopped && (
                  <>
                    <dt>{t('stopped')}</dt>
                    <dd>{t(ticket.serviceStopped)}</dd>
                  </>
                )}
                <dt>{t('raisedBy')}</dt>
                <dd>
                  {ticket.requester.name} ({ticket.requester.employeeId}
                  {ticket.requester.department && `, ${ticket.requester.department}`})
                </dd>
                <dt>{t('raised')}</dt>
                <dd>{formatDate(ticket.createdAt, t.locale)}</dd>
                {ticket.priority && (
                  <>
                    <dt>{t('priorityTitle')}</dt>
                    <dd>{t(priorityKey(ticket.priority))}</dd>
                  </>
                )}
                <SlaFacts sla={ticket.sla} t={t} />
                {ticket.resolution && !isMine && (
                  <>
                    <dt>{t('resolutionLabel')}</dt>
                    <dd>{ticket.resolution.summary}</dd>
                  </>
                )}
                {ticket.feedback && !isMine && (
                  <>
                    <dt>Employee rating</dt>
                    <dd>
                      {ticket.feedback.rating ? `${ticket.feedback.rating} of 5` : 'No rating'}
                      {ticket.feedback.comment && ` – “${ticket.feedback.comment}”`}
                    </dd>
                  </>
                )}
                {ticket.reopenCount > 0 && (
                  <>
                    <dt>Reopened</dt>
                    <dd>{ticket.reopenCount}×</dd>
                  </>
                )}
              </dl>
            </section>
            {/* The emergency warning always; how it was routed only while an admin must decide. */}
            {ticket.routingInfo && (
              <RoutingExplanation info={ticket.routingInfo} details={ticket.status === 'TRIAGE'} />
            )}
            {deskView && !isMine && <InternalNotes ticket={ticket} t={t} />}
            {deskView &&
              ticket.translation &&
              !sameWords(ticket.translation, ticket.description) && (
                <section className="panel" aria-labelledby="translation-title">
                  <h3 id="translation-title" className="panel-title">
                    English translation
                  </h3>
                  <p className="translation" lang="en">
                    {ticket.translation}
                  </p>
                </section>
              )}
          </aside>
        </div>
      </section>
    </VoiceContext.Provider>
  );
}
