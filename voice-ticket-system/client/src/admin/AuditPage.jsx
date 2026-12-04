// Admin audit report: who changed what, when and why, with filters and an export. Exports are
// themselves audited, and mobile numbers and emails are masked in the exported file.
import { useEffect, useMemo, useState } from 'react';
import { formatDate } from '../api.js';

const EMPTY = { from: '', to: '', action: '', entity: '' };
const words = (action) => action.replaceAll('_', ' ').toLowerCase();

function describe(changes) {
  if (!changes || typeof changes !== 'object') return '';
  return Object.entries(changes)
    .map(([field, change]) => {
      const show = (v) =>
        v == null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return change && typeof change === 'object' && ('from' in change || 'to' in change)
        ? `${field}: ${show(change.from)} → ${show(change.to)}`
        : `${field}: ${show(change)}`;
    })
    .join('; ');
}

export function AuditPage({ api, notify }) {
  const [form, setForm] = useState(EMPTY);
  const [filters, setFilters] = useState(EMPTY);
  const [data, setData] = useState(null);
  const query = useMemo(
    () => new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString(),
    [filters],
  );

  useEffect(() => {
    api
      .get(`/audit-report?${query}`)
      .then(setData)
      .catch((err) => notify(err.message));
  }, [api, notify, query]);

  async function download(format) {
    try {
      await api.download(`/audit-report/export?${query}&format=${format}`, `audit.${format}`);
    } catch (err) {
      notify(err.message);
    }
  }

  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  return (
    <section className="panel">
      <h2>Audit log</h2>
      <p>
        Every change to master data, settings, routing and notification settings, and every export,
        with who made it and the reason given. Ticket history is on each ticket. The default period
        is the last 30 days.
      </p>
      <form
        className="report-filters"
        onSubmit={(event) => {
          event.preventDefault();
          setFilters(form);
        }}
      >
        <label>
          From
          <input type="date" value={form.from} onChange={set('from')} />
        </label>
        <label>
          To
          <input type="date" value={form.to} onChange={set('to')} />
        </label>
        <label>
          Action
          <select value={form.action} onChange={set('action')}>
            <option value="">Any action</option>
            {(data?.actions ?? []).map((action) => (
              <option key={action} value={action}>
                {words(action)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Record type
          <input value={form.entity} placeholder="e.g. Employee" onChange={set('entity')} />
        </label>
        <div className="actions">
          <button>Show</button>
          <button type="button" className="secondary" onClick={() => download('csv')}>
            Export CSV
          </button>
          <button type="button" className="secondary" onClick={() => download('xlsx')}>
            Export Excel
          </button>
        </div>
      </form>
      {!data && <p>Loading…</p>}
      {data && (
        <>
          <p>
            {data.total} event(s)
            {data.total > data.limit &&
              `; the latest ${data.limit} are shown. Narrow the filters or export`}
            .
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>Record</th>
                  <th>Changes</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e._id}>
                    <td>{formatDate(e.at)}</td>
                    <td>{e.actor ? `${e.actor.name} (${e.actor.employeeId})` : 'system'}</td>
                    <td>{words(e.action)}</td>
                    <td>{e.entity}</td>
                    <td className="changes">{describe(e.changes)}</td>
                    <td>{e.reason ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
