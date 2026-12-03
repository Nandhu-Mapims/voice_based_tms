import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

const OUTCOME_LABELS = {
  OK: 'Transcribed',
  NO_SPEECH: 'No speech heard',
  AUDIO_REJECTED: 'Recording refused (unreadable, too long or too short)',
  PAUSED: 'Not sent: voice paused',
  NOT_CONFIGURED: 'Not sent: no Sarvam key',
  INVALID_AUDIO: 'Refused by Sarvam (400)',
  AUTH: 'Invalid Sarvam key',
  QUOTA: 'Sarvam credits exhausted',
  RATE_LIMIT: 'Sarvam busy or rate-limited',
  UPSTREAM: 'Sarvam error (5xx)',
  REJECTED: 'Other Sarvam refusal',
  TIMEOUT: 'Timed out',
  NETWORK: 'Network failure',
  BAD_RESPONSE: 'Unexpected Sarvam reply',
};
const LANGUAGE_NAMES = { 'ta-IN': 'Tamil', 'en-IN': 'English', unknown: 'Detect' };
const languageName = (code) => (code ? (LANGUAGE_NAMES[code] ?? code) : '—');
const number = (value) => (value == null ? '—' : value.toLocaleString('en-IN'));

function StatusLine({ status, onResume, busy }) {
  if (status.available) return <p>Voice input is available.</p>;
  if (status.reason === 'NOT_CONFIGURED')
    return <p className="warn">Voice input is off: SARVAM_API_KEY is not set. Staff can type.</p>;
  return (
    <div className="callout">
      <p>
        Voice input is paused until {formatDate(status.until)} because Sarvam reported{' '}
        {status.reason === 'AUTH' ? 'an invalid API key' : 'no remaining credits'}. Staff are asked
        to type. Fix the key or add credits, then resume.
      </p>
      <div>
        <button disabled={busy} onClick={onResume}>
          Resume voice input now
        </button>
      </div>
    </div>
  );
}

function Keyterms({ api, notify }) {
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get('/voice/settings')
      .then((settings) => setText(settings.keyterms.join('\n')))
      .catch((err) => notify(err.message));
  }, [api, notify]);

  const terms = text
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api.put('/voice/settings', { keyterms: terms, reason });
      setText(result.keyterms.join('\n'));
      setReason('');
      notify(`Saved ${result.keyterms.length} keyterm(s). They apply to new recordings.`);
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      <p>
        Words Sarvam should listen for: department and unit names, equipment and local terms (one
        per line, at most 50, each up to 64 characters). They help but do not guarantee spelling.
        Keep a change only if the test set shows it helps.
      </p>
      <label>
        Keyterms ({terms.length} of 50)
        <textarea rows="8" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label>
        Reason for the change
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div>
        <button disabled={busy || terms.length > 50}>Save keyterms</button>
      </div>
    </form>
  );
}

export function VoicePage({ api, notify }) {
  const [days, setDays] = useState(30);
  const [usage, setUsage] = useState(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get(`/voice/usage?days=${days}`)
      .then(setUsage)
      .catch((err) => notify(err.message));
  }, [api, days, notify, version]);

  async function resume() {
    setBusy(true);
    try {
      await api.post('/voice/resume');
      notify('Voice input resumed.');
      setVersion((v) => v + 1);
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="row">
        <h2>Voice (Sarvam speech-to-text)</h2>
        <label className="compact">
          Period
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </label>
      </div>
      {!usage && <p>Loading…</p>}
      {usage && (
        <>
          <StatusLine status={usage.status} onResume={resume} busy={busy} />
          <dl className="stats">
            <div>
              <dt>Recordings</dt>
              <dd>{number(usage.totals.requests)}</dd>
            </div>
            <div>
              <dt>Transcribed</dt>
              <dd>{number(usage.totals.succeeded)}</dd>
            </div>
            <div className={usage.totals.failed ? 'warn' : ''}>
              <dt>Service failures</dt>
              <dd>{number(usage.totals.failed)}</dd>
            </div>
            <div>
              <dt>Audio billed</dt>
              <dd>{number(usage.totals.audioMinutes)} min</dd>
            </div>
            <div>
              <dt>Estimated cost</dt>
              <dd>₹{number(usage.totals.estimatedCost)}</dd>
            </div>
            <div>
              <dt>Time to text (median / 95%)</dt>
              <dd>
                {usage.totals.medianLatencyMs == null
                  ? '—'
                  : `${(usage.totals.medianLatencyMs / 1000).toFixed(1)} / ${(usage.totals.p95LatencyMs / 1000).toFixed(1)} s`}
              </dd>
            </div>
          </dl>
          <small>
            Cost uses ₹{usage.costPerMinute} per minute before GST (SARVAM_COST_PER_MINUTE_INR);
            check it against the Sarvam invoice. {usage.totals.retried} transcription(s) needed a
            retry.
          </small>

          <h3>Outcomes</h3>
          <div className="table-wrap">
            <table>
              <tbody>
                {Object.entries(usage.byOutcome)
                  .sort((a, b) => b[1] - a[1])
                  .map(([outcome, count]) => (
                    <tr key={outcome}>
                      <td>{OUTCOME_LABELS[outcome] ?? outcome}</td>
                      <td>{number(count)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          <h3>Languages</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Chosen</th>
                  <th>Mode</th>
                  <th>Detected</th>
                  <th>Transcribed</th>
                  <th>Avg. length</th>
                  <th>Detection confidence</th>
                </tr>
              </thead>
              <tbody>
                {usage.languages.map((l) => (
                  <tr key={`${l.requested}-${l.mode}-${l.detected}`}>
                    <td>{languageName(l.requested)}</td>
                    <td>{l.mode === 'codemix' ? 'Mixed' : 'Standard'}</td>
                    <td>{languageName(l.detected)}</td>
                    <td>{number(l.count)}</td>
                    <td>{l.averageSeconds ?? '—'} s</td>
                    <td>
                      {l.averageProbability == null
                        ? '—'
                        : `${Math.round(l.averageProbability * 100)}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>How much staff corrected the text</h3>
          <p>
            Average share of the transcript changed before submitting, for voice tickets. A high
            figure for a language suggests poor recognition; compare with the test set.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Detected language</th>
                  <th>Voice tickets</th>
                  <th>Text changed</th>
                </tr>
              </thead>
              <tbody>
                {usage.edits.map((e) => (
                  <tr key={e.languageCode ?? 'none'}>
                    <td>{languageName(e.languageCode)}</td>
                    <td>{number(e.tickets)}</td>
                    <td>{e.averageEditedPercent == null ? '—' : `${e.averageEditedPercent}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>By day</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Recordings</th>
                  <th>Audio (min)</th>
                  <th>Failures</th>
                </tr>
              </thead>
              <tbody>
                {usage.daily.map((d) => (
                  <tr key={d.date}>
                    <td>{d.date}</td>
                    <td>{number(d.requests)}</td>
                    <td>{number(d.audioMinutes)}</td>
                    <td className={d.failures ? 'warn' : ''}>{number(d.failures)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>Recent failures</h3>
          {!usage.recentFailures.length && <p>None in this period.</p>}
          <ul className="history">
            {usage.recentFailures.map((f) => (
              <li key={f._id}>
                {formatDate(f.at)} · {OUTCOME_LABELS[f.outcome] ?? f.outcome}
                {f.vendorStatus && ` · HTTP ${f.vendorStatus}`}
                {f.vendorCode && ` · ${f.vendorCode}`}
                {f.attempts > 1 && ` · ${f.attempts} attempts`}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Keyterms</h3>
      <Keyterms api={api} notify={notify} />
    </section>
  );
}
