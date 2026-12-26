import { useEffect, useRef, useState } from 'react';
import { formatDate } from '../api.js';
import { Icon } from '../icons.jsx';
import { clearDraft, editedPercent, loadDraft, newDraft, saveDraft } from '../drafts.js';
import { priorityKey } from '../routing.jsx';
import { Recorder } from './Recorder.jsx';
import {
  acceptFiles,
  errorText,
  FILE_ACCEPT,
  fileForm,
  MAX_FILES,
  StatusBadge,
} from './common.jsx';

// A finger, not a mouse: the department search does not raise the keyboard by itself.
const TOUCH_SCREEN = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
// Summary results shown in the box, with what to say when there is no summary. Others
// (the AI switched off, text too short) leave the box out.
const SUMMARY_SHOWN = new Map([
  ['OK', null],
  ['ERROR', 'summaryFailed'],
  ['LIMIT', 'summaryLimit'],
  ['PRIVACY', 'summaryPrivacy'],
]);
// One report may go to this many departments (the server's limit): a linked ticket each.
const MAX_DEPARTMENTS = 3;
const MIN_DESCRIPTION = 10;
// Wait before asking the AI again after it did not answer (busy or slow).
const SUGGEST_RETRY_MS = 4000;

// Place words come back in lower case ("ward 3", "icu"); show them the way staff write them.
const PLACE_ACRONYMS = new Set(['icu', 'nicu', 'picu', 'ccu', 'hdu', 'ot', 'opd', 'ipd', 'er']);
const placeText = (places) =>
  places
    .map((place) =>
      place
        .split(' ')
        .map((word) =>
          PLACE_ACRONYMS.has(word)
            ? word.toUpperCase()
            : word.charAt(0).toUpperCase() + word.slice(1),
        )
        .join(' '),
    )
    .join(', ');

/**
 * Which department the ticket is sent to: the suggested one (preselected), or another one the
 * employee picks. Without a suggestion, none (undefined: the helpdesk decides) until one is
 * picked. null when another was asked for but none is known (it left the list).
 */
function chosenDepartment(draft, departments, suggested) {
  const known = departments.some((d) => d._id === draft.departmentId) ? draft.departmentId : '';
  if (!suggested) return known || undefined;
  if (departmentAnswer(draft, suggested) === 'YES') return suggested._id;
  return known || null;
}

/**
 * The further departments the report also goes to: the suggested ones the employee kept, never
 * the main one, at most two.
 */
function extraDepartments(draft, departments, hint, mainId) {
  const find = (id) => departments.find((d) => d._id === id);
  const kept = (hint?.more ?? [])
    .map((m) => find(m._id))
    .filter((d) => d && draft.alsoAnswers?.[d._id] !== false);
  const seen = new Set(mainId ? [mainId] : []);
  return kept.filter((d) => !seen.has(d._id) && seen.add(d._id)).slice(0, MAX_DEPARTMENTS - 1);
}

/**
 * Other departments for separate problems in the same report. Those the text points to are
 * ticked already; the employee may untick them.
 */
function AlsoDepartments({ t, departments, hint, draft, update, mainId }) {
  const offered = (hint?.more ?? [])
    .map((m) => ({ dept: departments.find((d) => d._id === m._id), category: m.category }))
    .filter((o) => o.dept && o.dept._id !== mainId);
  const chosen = extraDepartments(draft, departments, hint, mainId);
  const full = chosen.length >= MAX_DEPARTMENTS - 1;
  if (!offered.length) return null;
  return (
    <div className="also-departments">
      <p className="hint">{t('departmentAlsoNeeded')}</p>
      <div className="choices-row">
        {offered.map(({ dept, category }) => {
          const on = chosen.some((c) => c._id === dept._id);
          return (
            <label key={dept._id} className="chip also-chip">
              <input
                type="checkbox"
                checked={on}
                disabled={!on && full}
                onChange={(e) =>
                  update({ alsoAnswers: { ...draft.alsoAnswers, [dept._id]: e.target.checked } })
                }
              />
              <span aria-hidden="true">{on ? '✓' : '+'}</span>
              {dept.name}
              {category && <small> ({category.name})</small>}
            </label>
          );
        })}
      </div>
      {chosen.length > 0 && (
        <p className="hint" aria-live="polite">
          {t('departmentLinkedNote', { n: chosen.length + 1 })}
        </p>
      )}
    </div>
  );
}

/**
 * Whether the suggested department is kept: YES by default; NO once another one is picked (also
 * before any suggestion), unless it is the suggested one anyway. An older draft's "not sure"
 * counts as yes.
 */
function departmentAnswer(draft, suggested) {
  const answer = draft.departmentAnswer === 'NO' ? 'NO' : 'YES';
  return answer === 'NO' && draft.departmentId === suggested?._id ? 'YES' : answer;
}

/**
 * Shown when the report sounds like an emergency (fire, smoke, oxygen, violence…): whom to call
 * now. The ticket can still be sent, but it never brings help by itself.
 */
function EmergencyNotice({ t, emergency }) {
  return (
    <section className="emergency-notice" role="alert" aria-labelledby="emergency-title">
      <h3 id="emergency-title">{t('emergencyTitle')}</h3>
      {emergency.message && <p>{emergency.message}</p>}
      {emergency.contacts?.length > 0 ? (
        <ul className="emergency-numbers">
          {emergency.contacts.map((contact) => (
            <li key={`${contact.label}-${contact.phone}`}>
              <a className="button" href={`tel:${contact.phone.replace(/[\s-]/g, '')}`}>
                {t('emergencyCall')} {contact.label} · {contact.phone}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('emergencyNoNumbers')}</p>
      )}
      <p className="emergency-ticket">{t('emergencyTicketToo')}</p>
    </section>
  );
}

/**
 * A department list that fits the card: a button showing the choice; it opens a searchable list
 * with each department's name and, in small text, what it handles. The suggested department
 * comes first, marked and highlighted. With nothing chosen the button shows `placeholder` (the
 * helpdesk then decides). Arrow keys, Enter and Escape work in the search box.
 */
function DepartmentPicker({
  t,
  label,
  value,
  options,
  placeholder,
  suggestedId,
  invalid,
  onChange,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const boxRef = useRef(null);
  const buttonRef = useRef(null);
  const selected = options.find((d) => d._id === value);
  const words = query.trim().toLowerCase();
  const ordered = [
    ...options.filter((d) => d._id === suggestedId),
    ...options.filter((d) => d._id !== suggestedId),
  ];
  const shown = [
    ...ordered.filter(
      (d) => !words || `${d.name} ${d.handles.join(' ')}`.toLowerCase().includes(words),
    ),
  ];
  const badge = <span className="dept-badge">{t('departmentSuggestedBadge')}</span>;

  // A tap or click outside closes the list.
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => {
      if (!boxRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    // On a phone the list may open low on the screen: bring it up.
    if (window.matchMedia?.('(max-width: 900px)').matches)
      boxRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const show = () => {
    setQuery('');
    setActive(
      Math.max(
        0,
        shown.findIndex((d) => d._id === value),
      ),
    );
    setOpen(true);
  };
  const choose = (id) => {
    onChange(id);
    setOpen(false);
    buttonRef.current?.focus();
  };
  const keys = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (i + step + shown.length) % shown.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (shown[active]) choose(shown[active]._id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    }
  };

  return (
    <div className={`dept-picker${open ? ' open' : ''}`} ref={boxRef}>
      <button
        type="button"
        ref={buttonRef}
        className={`dept-trigger${value && value === suggestedId ? ' is-suggested' : ''}`}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        data-value={value}
        onClick={() => (open ? setOpen(false) : show())}
      >
        <span className="dept-trigger-text">
          {selected ? (
            <strong>{selected.name}</strong>
          ) : (
            <span className="dept-placeholder">{placeholder}</span>
          )}
          {selected?.handles.length > 0 && <small>{selected.handles.join(', ')}</small>}
        </span>
        {value && value === suggestedId && badge}
        <Icon name="chevron" size={18} />
      </button>
      {open && (
        <div className="dept-popover">
          <div className="dept-search">
            <Icon name="search" size={18} />
            <input
              // With a mouse the search box takes the typing at once; on a touch screen the
              // keyboard would cover the list, so it waits for a tap.
              autoFocus={!TOUCH_SCREEN}
              role="combobox"
              aria-label={t('departmentSearch')}
              aria-expanded="true"
              aria-controls="dept-options"
              aria-activedescendant={shown[active] ? `dept-option-${active}` : undefined}
              placeholder={t('departmentSearch')}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={keys}
            />
          </div>
          <ul id="dept-options" role="listbox" aria-label={label} className="dept-options">
            {shown.map((d, i) => (
              <li
                key={d._id}
                id={`dept-option-${i}`}
                role="option"
                aria-selected={d._id === value}
                className={i === active ? 'active' : undefined}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(d._id)}
              >
                <span className="dept-option-text">
                  <strong>{d.name}</strong>
                  {d.handles.length > 0 && <small>{d.handles.join(', ')}</small>}
                </span>
                {d._id === suggestedId && badge}
                {d._id === value && <Icon name="check" size={18} />}
              </li>
            ))}
            {shown.length === 0 && words && (
              <li className="dept-empty">{t('departmentNoMatch')}</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

const PRIORITY_CHOICES = ['NORMAL', 'HIGH', 'URGENT'];

/** The priority shown and sent: the employee's pick, else the one suggested from the text. */
function shownPriority(draft, suggestion) {
  if (suggestion?.locked) return 'URGENT';
  return draft.priority || suggestion?.level || 'NORMAL';
}

/**
 * Normal, High or Urgent: preselected from the text (urgent words, the category, an emergency)
 * and changeable; the department's time targets follow it. An emergency stays urgent.
 */
function PriorityStep({ t, suggestion, draft, update }) {
  const value = shownPriority(draft, suggestion);
  const locked = Boolean(suggestion?.locked);
  const auto = locked || !draft.priority;
  return (
    <fieldset className="priority-step">
      <legend className="field-head">
        {t('priorityTitle')}
        {suggestion && auto && (
          <small className="auto-note" aria-live="polite">
            {locked ? t('priorityLocked') : t('prioritySuggested')}
          </small>
        )}
      </legend>
      <div className="priority-choices">
        {PRIORITY_CHOICES.map((choice) => (
          <label
            key={choice}
            className={`priority-choice p-${choice.toLowerCase()}${value === choice ? ' on' : ''}`}
          >
            <input
              type="radio"
              name="priority"
              className="sr-only"
              value={choice}
              checked={value === choice}
              disabled={locked && choice !== 'URGENT'}
              onChange={() => update({ priority: choice })}
            />
            <span className="priority-dot" aria-hidden="true" />
            {t(priorityKey(choice))}
          </label>
        ))}
      </div>
      <small className="priority-hint">{t(`priorityHint${priorityKey(value).slice(8)}`)}</small>
    </fieldset>
  );
}

function DepartmentStep({ t, departments, hint, typed, suggested, draft, update, invalid }) {
  const value = chosenDepartment(draft, departments, suggested) ?? '';
  // The AI and the keywords disagree: the keywords' department is one tap away.
  const alternative =
    suggested &&
    departments.find((d) => d._id !== suggested._id && d._id === hint.alternative?._id);
  return (
    <fieldset className="department-step">
      <legend className="field-head">
        {t('departmentChoose')}
        {suggested && (
          <small className="suggested-department" aria-live="polite">
            {hint.source === 'AI' ? t('departmentSuggestedAi') : t('departmentSuggestedNote')}
          </small>
        )}
      </legend>
      {!suggested &&
        // Said only when the rules found nothing; while typing, the field stays quiet.
        typed &&
        hint && (
          <p className="hint" aria-live="polite">
            {t('departmentNoSuggestion')}
          </p>
        )}
      <DepartmentPicker
        t={t}
        label={t('departmentChoose')}
        value={value}
        options={departments}
        suggestedId={suggested?._id}
        placeholder={t('departmentPlaceholder')}
        invalid={invalid}
        // A department picked before any suggestion is kept when one arrives later.
        onChange={(id) => update({ departmentId: id, departmentAnswer: id ? 'NO' : '' })}
      />
      {alternative && value !== alternative._id && (
        <p className="hint alternative-department">
          {t('departmentAlsoPossible')}{' '}
          <button
            type="button"
            className="link"
            onClick={() => update({ departmentAnswer: 'NO', departmentId: alternative._id })}
          >
            {alternative.name}
          </button>
          {hint.alternative.category && <small> ({hint.alternative.category.name})</small>}
        </p>
      )}
      <AlsoDepartments
        t={t}
        departments={departments}
        hint={hint}
        draft={draft}
        update={update}
        mainId={chosenDepartment(draft, departments, suggested) ?? undefined}
      />
    </fieldset>
  );
}

function Receipt({ t, receipt, onAnother }) {
  const headingRef = useRef(null);
  useEffect(() => headingRef.current?.focus(), []);
  const { ticket, added, failed } = receipt;
  return (
    <section className="panel receipt" aria-labelledby="receipt-title">
      <h2 id="receipt-title" ref={headingRef} tabIndex="-1">
        ✓ {t('receiptTitle')}
      </h2>
      <dl className="facts big-facts">
        <dt>{t('ticketNumber')}</dt>
        <dd>
          <strong className="ticket-number">{ticket.number}</strong>
        </dd>
        <dt>{t('submittedAt')}</dt>
        <dd>{formatDate(ticket.createdAt, t.locale)}</dd>
        <dt>{t('sentTo')}</dt>
        <dd>
          {ticket.department?.name ?? t('underReview')} <StatusBadge t={t} status={ticket.status} />
        </dd>
        {ticket.linked?.length > 0 && (
          <>
            <dt>{t('alsoSentTo')}</dt>
            <dd>
              <ul className="linked-tickets">
                {ticket.linked.map((l) => (
                  <li key={l.number}>
                    {l.department ?? t('underReview')} ·{' '}
                    <strong className="ticket-number">{l.number}</strong>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
      <p>
        {ticket.status === 'TRIAGE'
          ? t('nextTriage')
          : t('nextAssigned', { department: ticket.department.name })}
        {ticket.department?.serviceHours &&
          ` ${t('serviceHours', { hours: ticket.department.serviceHours })}`}
      </p>
      {added > 0 && <p>{t('filesAdded', { n: added })}</p>}
      {failed > 0 && (
        <p className="error" role="alert">
          {t('filesFailed')}
        </p>
      )}
      <div className="actions">
        <a className="button" href={`#/ticket/${ticket._id}`}>
          {t('viewTicket')}
        </a>
        <button type="button" className="secondary" onClick={onAnother}>
          {t('reportAnother')}
        </button>
      </div>
    </section>
  );
}

export function NewTicketPage({ api, user, t }) {
  const [draft, setDraft] = useState(() => loadDraft(user.employeeId));
  const [files, setFiles] = useState([]);
  const [fileNote, setFileNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [hint, setHint] = useState(null);
  // Short English summary of the text: { text, summary, reason, loading }. The last one stays
  // shown while a newer one is written. `summaryTry` asks again after a failure.
  const [summary, setSummary] = useState(null);
  const [summaryTry, setSummaryTry] = useState(0);
  const [departments, setDepartments] = useState([]);
  const [receipt, setReceipt] = useState(null);
  const inFlightRef = useRef(false); // blocks a second tap before React re-renders the button
  const descriptionRef = useRef(null);
  const text = draft.description.trim();

  useEffect(() => saveDraft(user.employeeId, draft), [user.employeeId, draft]);

  // Departments the employee can send to. Without the list (offline), the server decides.
  useEffect(() => {
    api
      .get('/tickets/departments')
      .then(setDepartments)
      .catch(() => {});
  }, [api]);

  // Department hint, once typing pauses. When the AI was busy and the department or the place is
  // still missing, it is asked once more a few seconds later, so a slow moment at Gemini does not
  // leave them empty.
  useEffect(() => {
    if (text.length < MIN_DESCRIPTION) return undefined;
    let current = true;
    let timeout;
    const ask = (attempt) => {
      api
        .post('/tickets/suggest', { text })
        .then((result) => {
          if (!current) return;
          if (
            result.aiUnavailable &&
            attempt === 0 &&
            !(result.department && result.location?.length)
          )
            timeout = setTimeout(() => ask(1), SUGGEST_RETRY_MS);
          setHint({ text, ...result });
          // "Where?" fills itself from place words in the description (spoken or typed) until
          // the employee types in it; a value they typed is never replaced.
          const place = placeText(result.location ?? []);
          setDraft((d) =>
            (d.location.trim() && !d.locationAuto) || d.location === place
              ? d
              : { ...d, location: place, locationAuto: Boolean(place) },
          );
        })
        .catch(() => {});
    };
    timeout = setTimeout(() => ask(0), 700);
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [api, text]);

  // English summary, once typing pauses a little longer (or the spoken text has arrived).
  useEffect(() => {
    if (text.length < MIN_DESCRIPTION) return undefined;
    let current = true;
    const timeout = setTimeout(() => {
      setSummary((s) => ({ ...s, loading: true }));
      api
        .post('/tickets/summary', { text })
        .then(
          (result) =>
            current && setSummary({ text, summary: result.summary, reason: result.reason }),
        )
        .catch(() => current && setSummary({ text, summary: null, reason: 'ERROR' }));
    }, 1200);
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [api, text, summaryTry]);
  const shownSummary = text.length >= MIN_DESCRIPTION ? summary : null;

  const set = (field, value) => setDraft((d) => ({ ...d, [field]: value }));

  const update = (patch) => setDraft((d) => ({ ...d, ...patch }));

  // A long recording arrives in pieces; the later pieces continue the same line.
  function addTranscript({ transcript, transcriptionId, continued }) {
    setDraft((d) => ({
      ...d,
      description: d.description.trim()
        ? `${d.description.trim()}${continued ? ' ' : '\n'}${transcript}`
        : transcript,
      recordings: [...(d.recordings ?? []), { id: transcriptionId, text: transcript }],
      source: 'VOICE',
    }));
    descriptionRef.current?.focus();
  }

  function pickFiles(event) {
    const { accepted, rejected, tooMany } = acceptFiles([...event.target.files], files.length);
    event.target.value = '';
    setFiles([...files, ...accepted]);
    setFileNote(
      [...rejected.map((name) => t('fileRejected', { name })), tooMany ? t('tooManyFiles') : '']
        .filter(Boolean)
        .join(' '),
    );
  }

  async function submit(event) {
    event.preventDefault();
    if (inFlightRef.current) return;
    if (text.length < MIN_DESCRIPTION) {
      setError(t('descriptionTooShort'));
      descriptionRef.current?.focus();
      return;
    }
    const departmentId = chosenDepartment(draft, departments, suggested);
    if (departmentId === null) {
      setError(t('departmentPickError'));
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const ticket = await api.post('/tickets', {
        clientRequestId: draft.clientRequestId,
        description: text,
        location: draft.location.trim() || undefined,
        source: draft.source,
        departmentId,
        // What the form shows: the employee's pick or the suggestion (the SLA targets follow it).
        priority: shownPriority(draft, shownHint ? shownHint.priority : null),
        alsoDepartmentIds: extraDepartments(
          draft,
          departments,
          text.length >= MIN_DESCRIPTION ? hint : null,
          departmentId,
        ).map((d) => d._id),
        voice: draft.recordings?.length
          ? {
              transcriptionIds: draft.recordings.map((r) => r.id),
              editedPercent: editedPercent(draft.recordings, text),
            }
          : undefined,
      });
      // Each ticket of the report gets the files, so every department sees them.
      const targets = [ticket, ...(ticket.linked ?? []).filter((l) => l._id)];
      let added = 0;
      let failed = 0;
      for (const [index, file] of files.entries()) {
        setProgress(t('uploading', { n: index + 1, total: files.length }));
        let ok = true;
        for (const target of targets) {
          try {
            await api.post(`/tickets/${target._id}/attachments`, fileForm(file));
          } catch {
            ok = false;
          }
        }
        if (ok) added += 1;
        else failed += 1;
      }
      clearDraft(user.employeeId);
      setReceipt({ ticket, added, failed });
    } catch (err) {
      // The draft stays on the device; submitting again sends the same request id, so a ticket
      // that was in fact created is returned rather than duplicated.
      setError(errorText(t, err));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
      setProgress('');
    }
  }

  function startAgain() {
    setDraft(newDraft());
    setFiles([]);
    setFileNote('');
    setHint(null);
    setError('');
    setReceipt(null);
  }

  if (receipt) return <Receipt t={t} receipt={receipt} onAnother={startAgain} />;

  const shownHint = text.length >= MIN_DESCRIPTION && hint;
  // The suggestion counts only when the employee could also pick it from the list.
  const suggested =
    shownHint?.department && departments.find((d) => d._id === shownHint.department._id);
  const hasContent = Boolean(text || draft.location.trim());
  return (
    <section className="panel intake" aria-labelledby="new-title">
      <div className="intake-head">
        <h2 id="new-title">{t('newTitle')}</h2>

        <dl className="identity" aria-label={t('you')}>
          <div>
            <dt>{t('you')}</dt>
            <dd>{user.name}</dd>
          </div>
          <div>
            <dt>{t('employeeId')}</dt>
            <dd>{user.employeeId}</dd>
          </div>
          {user.department && (
            <div>
              <dt>{t('homeDepartment')}</dt>
              <dd>{user.department}</dd>
            </div>
          )}
        </dl>
      </div>

      <form className="intake-grid" onSubmit={submit} noValidate>
        <div className="intake-card intake-describe">
          <h3>{t('describeTitle')}</h3>
          <Recorder
            api={api}
            t={t}
            onTranscript={addTranscript}
            disabled={submitting}
            continuing={(draft.recordings ?? []).length > 0}
          />
          <label className="what-happened">
            {t('whatHappened')} *<small id="what-hint">{t('whatHappenedHint')}</small>
            <textarea
              ref={descriptionRef}
              required
              rows="4"
              maxLength="5000"
              aria-describedby="what-hint"
              aria-invalid={Boolean(error) && text.length < MIN_DESCRIPTION}
              value={draft.description}
              onChange={(e) => set('description', e.target.value)}
            />
          </label>
          {shownHint?.privacy?.length > 0 && (
            <p className="callout" aria-live="polite">
              {t('privacyWarning')}
            </p>
          )}
        </div>

        <div className="intake-card intake-details">
          <h3>{t('requestTitle')}</h3>
          {shownHint?.emergency && <EmergencyNotice t={t} emergency={shownHint.emergency} />}
          {shownSummary && SUMMARY_SHOWN.has(shownSummary.reason ?? 'OK') && (
            <div className="summary-box" aria-live="polite">
              <span className="summary-label">{t('summaryTitle')}</span>
              {shownSummary.summary && <p lang="en">{shownSummary.summary}</p>}
              {shownSummary.loading ? (
                <small>{t('summaryWorking')}</small>
              ) : (
                !shownSummary.summary && (
                  <small>
                    {t(SUMMARY_SHOWN.get(shownSummary.reason))}{' '}
                    {shownSummary.reason === 'ERROR' && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => setSummaryTry((n) => n + 1)}
                      >
                        {t('tryAgain')}
                      </button>
                    )}
                  </small>
                )
              )}
            </div>
          )}

          {departments.length > 0 && (
            <DepartmentStep
              t={t}
              departments={departments}
              hint={shownHint || null}
              typed={text.length >= MIN_DESCRIPTION}
              suggested={suggested}
              draft={draft}
              update={update}
              invalid={Boolean(error) && chosenDepartment(draft, departments, suggested) === null}
            />
          )}

          <PriorityStep
            t={t}
            suggestion={shownHint ? shownHint.priority : null}
            draft={draft}
            update={update}
          />

          <label>
            <span className="field-head">
              {t('where')}
              {draft.locationAuto && draft.location && (
                <small id="where-auto" className="auto-note">
                  {t('whereAuto')}
                </small>
              )}
            </span>
            <input
              maxLength="200"
              placeholder={t('whereHint')}
              value={draft.location}
              aria-describedby={draft.locationAuto ? 'where-auto' : undefined}
              onChange={(e) => update({ location: e.target.value, locationAuto: false })}
            />
          </label>

          <fieldset className="attach-field">
            <legend>{t('attachments')}</legend>
            {files.length < MAX_FILES && (
              <label className="dropzone">
                <input
                  type="file"
                  className="sr-only"
                  accept={FILE_ACCEPT}
                  multiple
                  onChange={pickFiles}
                />
                <span className="dropzone-button">
                  <Icon name="upload" size={20} /> {t('chooseFiles')}
                </span>
                <span className="dropzone-note">
                  {files.length ? t('filesChosen', { n: files.length }) : t('attachmentsHint')}
                </span>
              </label>
            )}
            {fileNote && (
              <p className="error" role="alert">
                {fileNote}
              </p>
            )}
            {files.length > 0 && (
              <ul className="file-list">
                {files.map((file, index) => (
                  <li key={`${file.name}-${file.size}-${file.lastModified}`}>
                    {file.name}
                    <button
                      type="button"
                      className="link"
                      aria-label={t('removeFile', { name: file.name })}
                      onClick={() => setFiles(files.filter((_, i) => i !== index))}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="big" disabled={submitting} aria-busy={submitting}>
            {submitting ? progress || t('submitting') : t('submit')}
          </button>
          {hasContent && !submitting && (
            <div className="row draft-row">
              <small>
                <Icon name="file" size={16} /> {t('draftSaved')}
              </small>
              <button type="button" className="link" onClick={startAgain}>
                {t('clearDraft')}
              </button>
            </div>
          )}
        </div>
      </form>
    </section>
  );
}
