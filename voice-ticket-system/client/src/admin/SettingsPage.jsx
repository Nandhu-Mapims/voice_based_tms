// Admin: retention values, and the history of every admin setting. Each save of the routing
// settings, SLA policy, notification settings, voice keyterms or retention is kept as a numbered
// version with who saved it and why.
import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

const RETENTION_LABELS = {
  transcriptionLogDays:
    'Voice transcription records (metadata only: duration, outcome, cost; never audio or text)',
  notificationDays: 'Alerts and WhatsApp delivery records',
};

function Retention({ api, notify }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get('/settings/retention')
      .then((result) => {
        setData(result);
        setForm(
          Object.fromEntries(Object.entries(result.settings).map(([k, v]) => [k, String(v)])),
        );
      })
      .catch((err) => notify(err.message));
  }, [api, notify]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    notify('');
    try {
      const settings = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v)]));
      const result = await api.put('/settings/retention', { settings, reason });
      setData(result);
      setReason('');
      notify('Retention saved.');
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!data || !form) return <p>Loading…</p>;
  return (
    <form onSubmit={save}>
      <p>
        The worker deletes older records every hour. Tickets, their files and the audit log are
        kept; how long to keep them is decided with the privacy review before go-live.
      </p>
      <div className="grid2">
        {Object.entries(data.limits).map(([key, limit]) => (
          <label key={key}>
            {RETENTION_LABELS[key] ?? key} (days, {limit.min}–{limit.max})
            <input
              type="number"
              required
              min={limit.min}
              max={limit.max}
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label>
        Reason for the change (recorded with the new version)
        <input
          required
          minLength={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="actions">
        <button disabled={busy}>Save retention</button>
      </div>
    </form>
  );
}

/** Top-level keys whose value differs from the previous version. */
function changedKeys(version, previous) {
  if (!previous) return null;
  const keys = new Set([...Object.keys(version.value ?? {}), ...Object.keys(previous.value ?? {})]);
  return [...keys].filter(
    (key) => JSON.stringify(version.value?.[key]) !== JSON.stringify(previous.value?.[key]),
  );
}

function Versions({ api, notify, setting }) {
  const [versions, setVersions] = useState(null);
  useEffect(() => {
    api
      .get(`/settings/history?setting=${encodeURIComponent(setting)}`)
      .then(setVersions)
      .catch((err) => notify(err.message));
  }, [api, notify, setting]);
  if (!versions) return <p>Loading…</p>;
  if (!versions.length) return <p>Not changed since history started.</p>;
  return (
    <ol className="history versions">
      {versions.map((v, i) => {
        const changed = Array.isArray(v.value) ? null : changedKeys(v, versions[i + 1]);
        return (
          <li key={v._id}>
            <strong>Version {v.version}</strong> · {formatDate(v.at)} ·{' '}
            {v.editor ? `${v.editor.name} (${v.editor.employeeId})` : 'system'}
            {v.reason && ` · ${v.reason}`}
            {changed && changed.length > 0 && <div>Changed: {changed.join(', ')}</div>}
            <details>
              <summary>Saved value</summary>
              <pre>{JSON.stringify(v.value, null, 2)}</pre>
            </details>
          </li>
        );
      })}
    </ol>
  );
}

export function SettingsPage({ api, notify }) {
  const [overview, setOverview] = useState(null);
  const [open, setOpen] = useState(null);
  useEffect(() => {
    api
      .get('/settings/history')
      .then(setOverview)
      .catch((err) => notify(err.message));
  }, [api, notify]);

  return (
    <>
      <section className="panel">
        <h2>Retention</h2>
        <Retention api={api} notify={notify} />
      </section>
      <section className="panel">
        <h2>Settings history</h2>
        <p>
          Every saved version of each admin setting, with who saved it and why. Category and
          department changes are in the Audit log; routing rule versions are on the Routing page.
        </p>
        {!overview && <p>Loading…</p>}
        {overview && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Current version</th>
                  <th>Last saved</th>
                  <th>
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {overview.map((s) => (
                  <tr key={s.setting}>
                    <td>{s.label}</td>
                    <td>{s.version || 'Defaults'}</td>
                    <td>{s.at ? formatDate(s.at) : '—'}</td>
                    <td>
                      {s.version > 0 && (
                        <button
                          className="secondary"
                          aria-expanded={open === s.setting}
                          onClick={() => setOpen(open === s.setting ? null : s.setting)}
                        >
                          {open === s.setting ? 'Hide versions' : 'Show versions'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {open && (
          <>
            <h3>{overview.find((s) => s.setting === open)?.label}</h3>
            <Versions key={open} api={api} notify={notify} setting={open} />
          </>
        )}
      </section>
    </>
  );
}
