import { useEffect, useRef, useState } from 'react';
import { formatDate } from '../api.js';
import { clearDraft, editedPercent, loadDraft, newDraft, saveDraft } from '../drafts.js';
import { Recorder } from './Recorder.jsx';
import {
  acceptFiles,
  errorText,
  FILE_ACCEPT,
  fileForm,
  MAX_FILES,
  StatusBadge,
} from './common.jsx';

const DEPARTMENT_ANSWERS = ['YES', 'NO', 'UNSURE'];
// One report may go to this many departments (the server's limit): a linked ticket each.
const MAX_DEPARTMENTS = 3;
const MIN_DESCRIPTION = 10;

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

const departmentLabel = (d) => (d.handles.length ? `${d.name} – ${d.handles.join(', ')}` : d.name);

/**
 * Which department the ticket is sent to: the suggested one (preselected), another one the
 * employee picks, or "not sure" (the helpdesk decides). Returns undefined for "not sure", and
 * null when the employee said "no" but has not picked one yet.
 */
function chosenDepartment(draft, departments, suggested) {
  const known = departments.some((d) => d._id === draft.departmentId) ? draft.departmentId : '';
  if (!suggested) return known || undefined;
  const answer = departmentAnswer(draft, suggested);
  if (answer === 'YES') return suggested._id;
  if (answer === 'UNSURE') return undefined;
  return known || null;
}

/**
 * The further departments the report also goes to: the suggested ones the employee kept, then
 * those they added, never the main one, at most two.
 */
function extraDepartments(draft, departments, hint, mainId) {
  const find = (id) => departments.find((d) => d._id === id);
  const kept = (hint?.more ?? [])
    .map((m) => find(m._id))
    .filter((d) => d && draft.alsoAnswers?.[d._id] !== false);
  const added = (draft.alsoAdded ?? []).map(find).filter(Boolean);
  const seen = new Set(mainId ? [mainId] : []);
  return [...kept, ...added]
    .filter((d) => !seen.has(d._id) && seen.add(d._id))
    .slice(0, MAX_DEPARTMENTS - 1);
}

/**
 * Other departments for separate problems in the same report. Those the text points to are
 * ticked already; the employee may untick them or add another department.
 */
function AlsoDepartments({ t, departments, hint, draft, update, mainId }) {
  const [adding, setAdding] = useState(false);
  const offered = (hint?.more ?? [])
    .map((m) => ({ dept: departments.find((d) => d._id === m._id), category: m.category }))
    .filter((o) => o.dept && o.dept._id !== mainId);
  const isOffered = (id) => offered.some((o) => o.dept._id === id);
  const chosen = extraDepartments(draft, departments, hint, mainId);
  const full = chosen.length >= MAX_DEPARTMENTS - 1;
  const added = chosen.filter((d) => !isOffered(d._id));
  const addable = departments.filter(
    (d) => d._id !== mainId && !isOffered(d._id) && !chosen.some((c) => c._id === d._id),
  );
  return (
    <div className="also-departments">
      {offered.length > 0 && <p className="hint">{t('departmentAlsoNeeded')}</p>}
      {(offered.length > 0 || added.length > 0) && (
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
          {added.map((d) => (
            <span key={d._id} className="chip also-chip">
              {d.name}
              <button
                type="button"
                className="link"
                aria-label={t('departmentRemove', { name: d.name })}
                onClick={() => update({ alsoAdded: draft.alsoAdded.filter((id) => id !== d._id) })}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {!full && addable.length > 0 && !adding && (
        <button type="button" className="link" onClick={() => setAdding(true)}>
          + {t('departmentAddAnother')}
        </button>
      )}
      {!full && addable.length > 0 && adding && (
        <label>
          {t('departmentAddAnother')}
          <select
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              update({ alsoAdded: [...(draft.alsoAdded ?? []), e.target.value] });
              setAdding(false);
            }}
          >
            <option value="">{t('departmentAddPick')}</option>
            {addable.map((d) => (
              <option key={d._id} value={d._id}>
                {departmentLabel(d)}
              </option>
            ))}
          </select>
        </label>
      )}
      {chosen.length > 0 && (
        <p className="hint" aria-live="polite">
          {t('departmentLinkedNote', { n: chosen.length + 1 })}
        </p>
      )}
    </div>
  );
}

/**
 * The answer to "send it to the suggested department?". It defaults to yes; a department picked
 * before any suggestion counts as "no, this one", unless it is the suggested one anyway.
 */
function departmentAnswer(draft, suggested) {
  const answer = draft.departmentAnswer || 'YES';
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

function DepartmentStep({ t, departments, hint, typed, suggested, draft, update, invalid }) {
  const answer = departmentAnswer(draft, suggested);
  const others = departments.filter((d) => d._id !== suggested?._id);
  // The AI and the keywords disagree: the keywords' department is one tap away.
  const alternative = suggested && others.find((d) => d._id === hint.alternative?._id);
  return (
    <fieldset className="department-step">
      <legend>{t('departmentChoose')}</legend>
      {suggested ? (
        <>
          <p className="suggested-department" aria-live="polite">
            {t('departmentSuggested')} <strong>{suggested.name}</strong>
            {(hint.category || hint.source === 'AI') && (
              <small>
                {' '}
                (
                {[hint.category?.name, hint.source === 'AI' && t('departmentByAi')]
                  .filter(Boolean)
                  .join(' · ')}
                )
              </small>
            )}
          </p>
          {alternative && (
            <p className="hint alternative-department">
              {t('departmentAlsoPossible')}{' '}
              <button
                type="button"
                className="link"
                aria-pressed={answer === 'NO' && draft.departmentId === alternative._id}
                onClick={() => update({ departmentAnswer: 'NO', departmentId: alternative._id })}
              >
                {alternative.name}
              </button>
              {hint.alternative.category && <small> ({hint.alternative.category.name})</small>}
            </p>
          )}
          <div className="choices-row" role="radiogroup" aria-label={t('departmentQuestion')}>
            {DEPARTMENT_ANSWERS.map((option) => (
              <label key={option} className="chip">
                <input
                  type="radio"
                  name="departmentAnswer"
                  value={option}
                  checked={answer === option}
                  onChange={() => update({ departmentAnswer: option })}
                />
                {t(`department${option}`)}
              </label>
            ))}
          </div>
        </>
      ) : (
        // Said only when the rules found nothing; while typing, the field stays quiet.
        typed &&
        hint && (
          <p className="hint" aria-live="polite">
            {t('departmentNoSuggestion')}
          </p>
        )
      )}
      {(!suggested || answer === 'NO') && (
        <label>
          <select
            aria-label={t('departmentChoose')}
            value={draft.departmentId}
            aria-invalid={invalid}
            onChange={(e) =>
              // Picked before any suggestion: keep it when a suggestion arrives later.
              update(
                suggested
                  ? { departmentId: e.target.value }
                  : { departmentId: e.target.value, departmentAnswer: e.target.value ? 'NO' : '' },
              )
            }
          >
            <option value="">{suggested ? t('departmentPick') : t('departmentNotSure')}</option>
            {others.map((d) => (
              <option key={d._id} value={d._id}>
                {departmentLabel(d)}
              </option>
            ))}
          </select>
        </label>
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

  // Department hint, once typing pauses.
  useEffect(() => {
    if (text.length < MIN_DESCRIPTION) return undefined;
    let current = true;
    const timeout = setTimeout(() => {
      api
        .post('/tickets/suggest', { text })
        .then((result) => {
          if (!current) return;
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
    }, 700);
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [api, text]);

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
      <h2 id="new-title">{t('newTitle')}</h2>
      <p>{t('newIntro')}</p>

      <dl className="identity" aria-label={t('you')}>
        <div>
          <dt>{t('you')}</dt>
          <dd>{user.name}</dd>
        </div>
        <div>
          <dt>{t('employeeId')}</dt>
          <dd>{user.employeeId}</dd>
        </div>
        <div>
          <dt>{t('homeDepartment')}</dt>
          <dd>{user.department ?? '—'}</dd>
        </div>
      </dl>

      <Recorder
        api={api}
        t={t}
        choice={draft.voiceChoice ?? 'unknown'}
        onChoice={(value) => set('voiceChoice', value)}
        onTranscript={addTranscript}
        disabled={submitting}
      />

      <form onSubmit={submit} noValidate>
        <label>
          {t('whatHappened')} *<small id="what-hint">{t('whatHappenedHint')}</small>
          <textarea
            ref={descriptionRef}
            required
            rows="5"
            maxLength="5000"
            aria-describedby="what-hint transcript-check"
            aria-invalid={Boolean(error) && text.length < MIN_DESCRIPTION}
            value={draft.description}
            onChange={(e) => set('description', e.target.value)}
          />
        </label>
        {draft.source === 'VOICE' && (
          <p id="transcript-check" className="check-note">
            {t('checkTranscript')}
          </p>
        )}
        {shownHint?.emergency && <EmergencyNotice t={t} emergency={shownHint.emergency} />}
        {shownHint?.privacy?.length > 0 && (
          <p className="callout" aria-live="polite">
            {t('privacyWarning')}
          </p>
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

        <label>
          {t('where')}
          <input
            maxLength="200"
            placeholder={t('whereHint')}
            value={draft.location}
            aria-describedby={draft.locationAuto ? 'where-auto' : undefined}
            onChange={(e) => update({ location: e.target.value, locationAuto: false })}
          />
          {draft.locationAuto && draft.location && (
            <small id="where-auto" className="auto-note">
              {t('whereAuto')}
            </small>
          )}
        </label>

        <fieldset>
          <legend>{t('attachments')}</legend>
          <small>{t('attachmentsHint')}</small>
          {files.length < MAX_FILES && (
            <input type="file" accept={FILE_ACCEPT} multiple onChange={pickFiles} />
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
          <div className="row">
            <small>{t('draftSaved')}</small>
            <button type="button" className="link" onClick={startAgain}>
              {t('clearDraft')}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
