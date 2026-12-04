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

const STARTED_WHEN = ['JUST_NOW', 'TODAY', 'YESTERDAY', 'EARLIER'];
const SERVICE_STOPPED = ['YES', 'NO', 'UNSURE'];
const MIN_DESCRIPTION = 10;

function Choices({ t, legend, name, options, value, onChange }) {
  return (
    <fieldset className="choices-row">
      <legend>{legend}</legend>
      {options.map((option) => (
        <label key={option} className="chip">
          <input
            type="radio"
            name={name}
            value={option}
            checked={value === option}
            onChange={() => onChange(option)}
          />
          {t(option)}
        </label>
      ))}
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
  const [receipt, setReceipt] = useState(null);
  const inFlightRef = useRef(false); // blocks a second tap before React re-renders the button
  const descriptionRef = useRef(null);
  const text = draft.description.trim();

  useEffect(() => saveDraft(user.employeeId, draft), [user.employeeId, draft]);

  // Department hint, once typing pauses.
  useEffect(() => {
    if (text.length < MIN_DESCRIPTION) return undefined;
    let current = true;
    const timeout = setTimeout(() => {
      api
        .post('/tickets/suggest', { text })
        .then((result) => current && setHint({ text, ...result }))
        .catch(() => {});
    }, 700);
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [api, text]);

  const set = (field, value) => setDraft((d) => ({ ...d, [field]: value }));

  function addTranscript({ transcript, transcriptionId }) {
    setDraft((d) => ({
      ...d,
      description: d.description.trim() ? `${d.description.trim()}\n${transcript}` : transcript,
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
    inFlightRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const ticket = await api.post('/tickets', {
        clientRequestId: draft.clientRequestId,
        description: text,
        location: draft.location.trim() || undefined,
        startedWhen: draft.startedWhen || undefined,
        serviceStopped: draft.serviceStopped || undefined,
        source: draft.source,
        voice: draft.recordings?.length
          ? {
              transcriptionIds: draft.recordings.map((r) => r.id),
              editedPercent: editedPercent(draft.recordings, text),
            }
          : undefined,
      });
      let added = 0;
      let failed = 0;
      for (const [index, file] of files.entries()) {
        setProgress(t('uploading', { n: index + 1, total: files.length }));
        try {
          await api.post(`/tickets/${ticket._id}/attachments`, fileForm(file));
          added += 1;
        } catch {
          failed += 1;
        }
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
        {shownHint && (
          <p className="hint" aria-live="polite">
            {shownHint.department
              ? t('likely', {
                  department: shownHint.category
                    ? `${shownHint.department.name} (${shownHint.category.name})`
                    : shownHint.department.name,
                })
              : t('likelyNone')}
          </p>
        )}
        {shownHint?.privacy?.length > 0 && (
          <p className="callout" aria-live="polite">
            {t('privacyWarning')}
          </p>
        )}

        <label>
          {t('where')}
          <input
            maxLength="200"
            placeholder={t('whereHint')}
            value={draft.location}
            onChange={(e) => set('location', e.target.value)}
          />
        </label>
        <Choices
          t={t}
          legend={t('when')}
          name="startedWhen"
          options={STARTED_WHEN}
          value={draft.startedWhen}
          onChange={(value) => set('startedWhen', value)}
        />
        <Choices
          t={t}
          legend={t('stopped')}
          name="serviceStopped"
          options={SERVICE_STOPPED}
          value={draft.serviceStopped}
          onChange={(value) => set('serviceStopped', value)}
        />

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
