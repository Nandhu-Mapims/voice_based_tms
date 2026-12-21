// Routing controls: mode and thresholds, spelling variants, a test box, live metrics, the review
// sample pilot owners check before automatic routing is switched on, and the test corpus.
import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { Candidates, PRIORITY_LABELS, REASON_TEXT } from '../routing.jsx';

const lines = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const percent = (value) => (value == null ? '—' : `${value}%`);
const minutes = (value) =>
  value == null ? '—' : value < 90 ? `${Math.round(value)} min` : `${(value / 60).toFixed(1)} h`;

const toForm = (settings) => ({
  mode: settings.mode,
  minScore: String(settings.minScore),
  minLead: String(settings.minLead),
  locationTerms: settings.locationTerms.join('\n'),
  urgentTerms: settings.urgentTerms.join('\n'),
  emergencyTerms: (settings.emergencyTerms ?? []).join('\n'),
  variants: settings.variants.map((v) => `${v.from} = ${v.to}`).join('\n'),
  classifier: Boolean(settings.classifier?.enabled),
});
const toSettings = (form) => ({
  mode: form.mode,
  minScore: Number(form.minScore),
  minLead: Number(form.minLead),
  locationTerms: lines(form.locationTerms),
  urgentTerms: lines(form.urgentTerms),
  emergencyTerms: lines(form.emergencyTerms),
  variants: lines(form.variants).map((line) => {
    const at = line.indexOf('=');
    return at < 0
      ? { from: line, to: '' }
      : { from: line.slice(0, at).trim(), to: line.slice(at + 1).trim() };
  }),
  classifier: { enabled: form.classifier },
});

function EvaluationSummary({ title, summary }) {
  return (
    <>
      <h4>{title}</h4>
      <dl className="stats">
        <div>
          <dt>Examples</dt>
          <dd>{summary.total}</dd>
        </div>
        <div>
          <dt>Would be assigned</dt>
          <dd>
            {summary.auto} <small>({percent(summary.autoPercent)})</small>
          </dd>
        </div>
        <div>
          <dt>Assigned correctly</dt>
          <dd>{percent(summary.accuracyPercent)}</dd>
        </div>
        <div className={summary.wrong ? 'warn' : undefined}>
          <dt>Wrong owner</dt>
          <dd>{summary.wrong}</dd>
        </div>
        <div>
          <dt>To triage</dt>
          <dd>{summary.triage}</dd>
        </div>
        <div>
          <dt>Suggestion right</dt>
          <dd>{percent(summary.suggestionRightPercent)}</dd>
        </div>
      </dl>
    </>
  );
}

function EvaluationResult({ result }) {
  return (
    <div className="detail">
      <EvaluationSummary
        title={`Current rules (version ${result.version})`}
        summary={result.current}
      />
      {result.draft && (
        <EvaluationSummary title="With the unsaved settings" summary={result.draft} />
      )}
      {result.rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <caption>Examples the rules get wrong or leave to triage</caption>
            <thead>
              <tr>
                <th>Text</th>
                <th>Should go to</th>
                <th>Rules</th>
                <th>Candidates</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.text}</td>
                  <td>{row.expectedName}</td>
                  <td className={row.outcome === 'WRONG' ? 'warn' : undefined}>
                    {row.outcome === 'TRIAGE'
                      ? `Triage: ${REASON_TEXT[row.reason] ?? row.reason}`
                      : `${row.outcome === 'WRONG' ? 'Wrong: ' : ''}${row.proposedName}`}
                    {row.before && row.before !== row.outcome && (
                      <small> (now {row.before.toLowerCase()})</small>
                    )}
                  </td>
                  <td>
                    <small>{row.candidates || '—'}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The numbers the intake form offers when a report sounds like an emergency. */
function EmergencyForm({ api, overview, notify, onSaved }) {
  const [message, setMessage] = useState(overview.emergency.message);
  // Each row has a key of its own, so editing or adding rows keeps the inputs in place.
  const blank = () => ({ key: crypto.randomUUID(), label: '', phone: '' });
  const [contacts, setContacts] = useState(() =>
    overview.emergency.contacts.length
      ? overview.emergency.contacts.map((c) => ({ ...c, key: crypto.randomUUID() }))
      : [blank()],
  );
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const change = (index, patch) =>
    setContacts(contacts.map((c, i) => (i === index ? { ...c, ...patch } : c)));

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    notify('');
    try {
      const filled = contacts
        .filter((c) => c.label.trim() || c.phone.trim())
        .map(({ label, phone }) => ({ label, phone }));
      const result = await api.put('/routing/emergency', {
        settings: { message, contacts: filled },
        reason,
      });
      setReason('');
      notify('Emergency numbers saved.');
      onSaved(result);
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      <p className="hint">
        Shown on the intake form when the text sounds like an emergency (emergency words above, or
        the AI classifier). Use the hospital&apos;s approved numbers; without any, the form tells
        the employee to call their area&apos;s emergency number.
      </p>
      {contacts.map((contact, index) => (
        <div className="grid2" key={contact.key}>
          <label>
            Name
            <input
              maxLength={40}
              value={contact.label}
              placeholder="e.g. Fire / Code Red"
              onChange={(e) => change(index, { label: e.target.value })}
            />
          </label>
          <label>
            Number
            <input
              inputMode="tel"
              maxLength={20}
              value={contact.phone}
              placeholder="e.g. 2222"
              onChange={(e) => change(index, { phone: e.target.value })}
            />
          </label>
        </div>
      ))}
      {contacts.length < 6 && (
        <button
          type="button"
          className="secondary"
          onClick={() => setContacts([...contacts, blank()])}
        >
          Add a number
        </button>
      )}
      <label>
        Instruction <small>(optional, at most 300 characters)</small>
        <textarea
          rows="2"
          maxLength={300}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <label>
        Reason for the change
        <input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="actions">
        <button disabled={busy}>Save emergency numbers</button>
      </div>
    </form>
  );
}

function SettingsForm({ api, overview, notify, onSaved }) {
  const [form, setForm] = useState(() => toForm(overview.settings));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [evaluation, setEvaluation] = useState(null);
  const [sample, setSample] = useState('');
  const [tried, setTried] = useState(null);
  const field = (name) => ({
    value: form[name],
    onChange: (e) => setForm({ ...form, [name]: e.target.value }),
  });

  async function run(action) {
    setBusy(true);
    notify('');
    try {
      await action();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  const save = (event) => {
    event.preventDefault();
    run(async () => {
      const result = await api.put('/routing/settings', { settings: toSettings(form), reason });
      setReason('');
      setForm(toForm(result.settings));
      notify(`Saved. Rules version ${result.version} is now in force.`);
      onSaved(result);
    });
  };

  const switchingOn = form.mode === 'AUTO' && overview.settings.mode !== 'AUTO';
  return (
    <form onSubmit={save}>
      <fieldset className="choices-row">
        <legend>Mode</legend>
        <label className="chip">
          <input
            type="radio"
            name="mode"
            checked={form.mode === 'SUGGEST'}
            onChange={() => setForm({ ...form, mode: 'SUGGEST' })}
          />
          Suggest only (every ticket to triage)
        </label>
        <label className="chip">
          <input
            type="radio"
            name="mode"
            checked={form.mode === 'AUTO'}
            onChange={() => setForm({ ...form, mode: 'AUTO' })}
          />
          Assign automatically when clear
        </label>
      </fieldset>
      {switchingOn && (
        <p className="callout">
          Switch on automatic assignment only after the pilot owners have reviewed a sample of
          suggested and triaged tickets (below) and agreed the figures. Sensitive categories stay in
          triage when “assign automatically” is unticked on the Categories page.
        </p>
      )}
      <div className="grid2">
        <label>
          Minimum score <small>(a single keyword scores 1, a two-word phrase 2)</small>
          <input type="number" min="1" max="20" step="1" required {...field('minScore')} />
        </label>
        <label>
          Minimum lead over the next department
          <input type="number" min="1" max="20" step="1" required {...field('minLead')} />
        </label>
      </div>
      <div className="grid2">
        <label>
          Place words <small>(never decide the department; one per line)</small>
          <textarea rows="8" {...field('locationTerms')} />
        </label>
        <label>
          Urgent words <small>(raise the priority only; one per line)</small>
          <textarea rows="8" {...field('urgentTerms')} />
        </label>
      </div>
      <label>
        Emergency words{' '}
        <small>
          (show the “call now” numbers on the form and make the ticket urgent; one per line. Tamil
          words also match longer words, so use phrases)
        </small>
        <textarea rows="8" {...field('emergencyTerms')} />
      </label>
      <label>
        Spelling and transliteration variants <small>(one per line: variant = standard word)</small>
        <textarea rows="8" {...field('variants')} />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={form.classifier}
          disabled={!overview.classifierAvailable && !form.classifier}
          onChange={(e) => setForm({ ...form, classifier: e.target.checked })}
        />
        Ask the AI classifier when the rules are unsure (suggestions only)
        {!overview.classifierAvailable && <small> — no classifier is connected</small>}
      </label>
      <label>
        Reason for the change
        <input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="actions">
        <button disabled={busy}>Save and publish</button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() =>
            run(async () =>
              setEvaluation(await api.post('/routing/evaluate', { settings: toSettings(form) })),
            )
          }
        >
          Check these settings against the corpus
        </button>
      </div>
      {evaluation && <EvaluationResult result={evaluation} />}

      <h3>Try a text</h3>
      <label>
        Issue text <small>(uses the settings above, saved or not)</small>
        <textarea rows="3" value={sample} onChange={(e) => setSample(e.target.value)} />
      </label>
      <div>
        <button
          type="button"
          className="secondary"
          disabled={busy || sample.trim().length < 3}
          onClick={() =>
            run(async () =>
              setTried(
                await api.post('/routing/test', { text: sample, settings: toSettings(form) }),
              ),
            )
          }
        >
          Show how it would be routed
        </button>
      </div>
      {tried && (
        <div className="detail" aria-live="polite">
          <dl className="facts">
            <dt>Result</dt>
            <dd>
              {tried.wouldAssign
                ? `Assigned to ${tried.suggestion.departmentName}`
                : `Triage — ${REASON_TEXT[tried.reason ?? 'SUGGEST_MODE']}`}
              {!tried.wouldAssign &&
                tried.suggestion &&
                ` Suggested: ${tried.suggestion.departmentName}`}
            </dd>
            <dt>Priority</dt>
            <dd>
              {PRIORITY_LABELS[tried.priority]}
              {tried.priorityReasons.length > 0 && ` (${tried.priorityReasons.join('; ')})`}
            </dd>
            <dt>Place mentioned</dt>
            <dd>{tried.location.join(', ') || '—'}</dd>
          </dl>
          <Candidates candidates={tried.candidates} />
        </div>
      )}
    </form>
  );
}

function Metrics({ api, notify }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  useEffect(() => {
    api
      .get(`/routing/metrics?days=${days}`)
      .then(setData)
      .catch((err) => notify(err.message));
  }, [api, notify, days]);
  return (
    <>
      <label className="narrow">
        Period
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </label>
      {data && (
        <>
          <dl className="stats">
            <div>
              <dt>Tickets</dt>
              <dd>{data.total}</dd>
            </div>
            <div>
              <dt>Department chosen by the employee</dt>
              <dd>
                {data.employeeRouted} <small>({percent(data.employeePercent)})</small>
              </dd>
            </div>
            <div className={data.employeeMoved ? 'warn' : undefined}>
              <dt>Employee's choice moved later</dt>
              <dd>{data.employeeMoved}</dd>
            </div>
            <div>
              <dt>Suggestion kept by the employee</dt>
              <dd>
                {percent(data.suggestionKeptPercent)}{' '}
                <small>of {data.suggestionsOffered} offered</small>
              </dd>
            </div>
            <div>
              <dt>Assigned automatically</dt>
              <dd>
                {data.autoRouted} <small>({percent(data.autoPercent)})</small>
              </dd>
            </div>
            <div>
              <dt>Sent to triage</dt>
              <dd>
                {data.triaged} <small>({percent(data.triagePercent)})</small>
              </dd>
            </div>
            <div className={data.waitingInTriage ? 'warn' : undefined}>
              <dt>Waiting in triage now</dt>
              <dd>{data.waitingInTriage}</dd>
            </div>
            <div>
              <dt>Automatic assignments checked</dt>
              <dd>{data.checkedAuto}</dd>
            </div>
            <div className={data.wrongOwner ? 'warn' : undefined}>
              <dt>Wrong owner (of checked)</dt>
              <dd>
                {data.wrongOwner} <small>({percent(data.wrongOwnerPercent)})</small>
              </dd>
            </div>
            <div>
              <dt>Overrides</dt>
              <dd>
                {data.overrides} <small>({percent(data.overridePercent)})</small>
              </dd>
            </div>
            <div>
              <dt>Triage agreed with the suggestion</dt>
              <dd>
                {percent(data.suggestionAgreementPercent)}{' '}
                <small>of {data.suggestionsDecided}</small>
              </dd>
            </div>
            <div>
              <dt>Time to first assignment (triaged, median)</dt>
              <dd>{minutes(data.timeToFirstAssignment.triaged.medianMinutes)}</dd>
            </div>
            <div>
              <dt>… 90th percentile</dt>
              <dd>{minutes(data.timeToFirstAssignment.triaged.p90Minutes)}</dd>
            </div>
          </dl>
          {Object.keys(data.triageReasons).length > 0 && (
            <ul className="history">
              {Object.entries(data.triageReasons).map(([reason, count]) => (
                <li key={reason}>
                  {count} × {REASON_TEXT[reason] ?? reason}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function ReviewItem({ api, ticket, departments, notify }) {
  const suggested = ticket.routingDetail?.suggestion?.department;
  const [departmentId, setDepartmentId] = useState(ticket.department?._id ?? suggested?._id ?? '');
  const [note, setNote] = useState('');
  const [verdict, setVerdict] = useState(undefined);
  async function save(event) {
    event.preventDefault();
    try {
      const result = await api.post(`/routing/review/${ticket._id}`, { departmentId, note });
      setVerdict(result.verdict ?? 'RECORDED');
    } catch (err) {
      notify(err.message);
    }
  }
  return (
    <li className="issue">
      <p>
        <a href={`#/ticket/${ticket._id}`}>{ticket.number}</a> · {formatDate(ticket.createdAt)}
        <br />
        {ticket.description}
      </p>
      <p>
        <small>
          {ticket.routing === 'AUTO'
            ? `Assigned automatically to ${suggested?.name ?? ticket.department?.name}`
            : `Triage (${REASON_TEXT[ticket.routingDetail?.reason] ?? 'no reason recorded'})${
                suggested ? `, suggested ${suggested.name}` : ''
              }; given to ${ticket.department?.name ?? '—'}`}
        </small>
      </p>
      {verdict ? (
        <p>
          <strong>
            {verdict === 'CORRECT' && 'Recorded: the rules were right.'}
            {verdict === 'WRONG' && 'Recorded: the rules chose the wrong department.'}
            {verdict === 'RECORDED' && 'Recorded.'}
          </strong>
        </p>
      ) : (
        <form className="inline" onSubmit={save}>
          <label>
            Right department
            <select required value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">Choose…</option>
              {departments.map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note (optional)
            <input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="secondary">Save review</button>
        </form>
      )}
    </li>
  );
}

function Review({ api, departments, notify }) {
  const [kind, setKind] = useState('AUTO');
  const [sample, setSample] = useState(null);
  const load = () =>
    api
      .get(`/routing/review?kind=${kind}&days=30&size=20`)
      .then(setSample)
      .catch((err) => notify(err.message));
  return (
    <>
      <p>
        A random sample of tickets from the last 30 days that nobody has reviewed yet. For each,
        choose the department that should have received it. Every answer is added to the corpus.
      </p>
      <div className="inline">
        <label>
          Tickets
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setSample(null);
            }}
          >
            <option value="AUTO">Assigned automatically</option>
            <option value="TRIAGE">Routed through triage</option>
          </select>
        </label>
        <button type="button" className="secondary" onClick={load}>
          Load a sample
        </button>
      </div>
      {sample?.length === 0 && <p>Nothing left to review in this period.</p>}
      {sample?.length > 0 && (
        <ul className="ticket-list">
          {sample.map((ticket) => (
            <ReviewItem
              key={ticket._id}
              api={api}
              ticket={ticket}
              departments={departments}
              notify={notify}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function Corpus({ api, departments, notify }) {
  const [version, setVersion] = useState(0);
  const [list, setList] = useState(null);
  const [text, setText] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [evaluation, setEvaluation] = useState(null);
  const [imported, setImported] = useState(null);

  useEffect(() => {
    api
      .get('/routing/examples')
      .then(setList)
      .catch((err) => notify(err.message));
  }, [api, notify, version]);

  async function attempt(action) {
    notify('');
    try {
      await action();
      setVersion((v) => v + 1);
    } catch (err) {
      notify(err.message);
    }
  }

  return (
    <>
      <p>
        Issue texts with the department that should receive them. Triage decisions, overrides and
        reviews are added automatically; you can also add examples or import a CSV with the columns{' '}
        <code>text</code>, <code>department</code> (code), and optionally <code>category</code>{' '}
        (code) and <code>note</code>. Use examples without patient details.
      </p>
      <div className="actions">
        <button
          type="button"
          onClick={() => attempt(async () => setEvaluation(await api.post('/routing/evaluate')))}
        >
          Score the current rules
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            api
              .download('/routing/examples.csv', 'routing-examples.csv')
              .catch((err) => notify(err.message))
          }
        >
          Download CSV
        </button>
        <label className="narrow">
          Import CSV (up to about 100 kB)
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => {
              const file = event.target.files[0];
              event.target.value = '';
              if (file)
                attempt(async () =>
                  setImported(
                    await api.post('/routing/examples/import', { csv: await file.text() }),
                  ),
                );
            }}
          />
        </label>
      </div>
      {imported && (
        <div className="notice">
          Added {imported.added} example(s).
          {imported.problems.length > 0 && (
            <ul className="history">
              {imported.problems.slice(0, 20).map((p) => (
                <li key={p.line}>
                  Line {p.line}: {p.problem}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {evaluation && <EvaluationResult result={evaluation} />}

      <form
        className="inline"
        onSubmit={(event) => {
          event.preventDefault();
          attempt(async () => {
            await api.post('/routing/examples', { text, departmentId });
            setText('');
          });
        }}
      >
        <label>
          Example text
          <input required minLength={3} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <label>
          Should go to
          <select required value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">Choose…</option>
            {departments.map((d) => (
              <option key={d._id} value={d._id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <button className="secondary">Add example</button>
      </form>

      {list && (
        <details>
          <summary>
            {list.total} example(s){list.total > list.examples.length && ', latest 500 shown'}
          </summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Text</th>
                  <th>Department</th>
                  <th>From</th>
                  <th>Added</th>
                  <th>Used</th>
                </tr>
              </thead>
              <tbody>
                {list.examples.map((example) => (
                  <tr key={example._id}>
                    <td>{example.text}</td>
                    <td>{example.department?.name}</td>
                    <td>
                      {example.source.toLowerCase()}
                      {example.ticket && ` · ${example.ticket.number}`}
                    </td>
                    <td>{formatDate(example.createdAt)}</td>
                    <td>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={example.active}
                          onChange={(e) =>
                            attempt(() =>
                              api.patch(`/routing/examples/${example._id}`, {
                                active: e.target.checked,
                              }),
                            )
                          }
                        />
                        <span className="visually-hidden">Use this example</span>
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}

export function RoutingPage({ api, notify }) {
  const [overview, setOverview] = useState(null);
  const [departments, setDepartments] = useState([]);
  useEffect(() => {
    Promise.all([api.get('/routing'), api.get('/departments?receiving=true')])
      .then(([routing, list]) => {
        setOverview(routing);
        setDepartments(list.filter((d) => d.active));
      })
      .catch((err) => notify(err.message));
  }, [api, notify]);

  if (!overview) return <section className="panel">…</section>;
  return (
    <section className="panel">
      <h2>Routing</h2>
      <p>
        Rules version <strong>{overview.version}</strong> ·{' '}
        {overview.settings.mode === 'AUTO'
          ? 'Clear tickets are assigned automatically; the rest go to triage.'
          : 'Suggest only: every ticket goes to triage with the rules’ suggestion.'}{' '}
        Location words never decide the department, urgent words only raise the priority, and
        anything uncertain goes to triage with the reason.
      </p>
      {overview.ignoredKeywords.length > 0 && (
        <p className="callout">
          These category keywords are place words and are ignored:{' '}
          {overview.ignoredKeywords.map((c) => `${c.code} (${c.terms.join(', ')})`).join('; ')}. Use
          a phrase that says what is wrong instead, such as “lab report”.
        </p>
      )}

      <h3>Settings</h3>
      {/* Remounted with the saved values after each save. */}
      <SettingsForm
        key={overview.version}
        api={api}
        overview={overview}
        notify={notify}
        onSaved={setOverview}
      />

      <h3>Emergency numbers</h3>
      <EmergencyForm
        key={JSON.stringify(overview.emergency)}
        api={api}
        overview={overview}
        notify={notify}
        onSaved={setOverview}
      />

      <h3>Metrics</h3>
      <Metrics api={api} notify={notify} />

      <h3>Review sample</h3>
      <Review api={api} departments={departments} notify={notify} />

      <h3>Test corpus</h3>
      <Corpus api={api} departments={departments} notify={notify} />

      <h3>Versions</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Version</th>
              <th>Published</th>
              <th>By</th>
              <th>Mode</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {overview.versions.map((v) => (
              <tr key={v.version}>
                <td>{v.version}</td>
                <td>{formatDate(v.createdAt)}</td>
                <td>{v.createdBy ?? 'System'}</td>
                <td>{v.mode === 'AUTO' ? 'Automatic' : 'Suggest only'}</td>
                <td>{v.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
