import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { Reveal } from '../pages/common.jsx';
import { HoursEditor, hoursMode, hoursValue, initialHours } from './HoursEditor.jsx';

/** The HR departments whose employees are this service department's staff. */
function StaffFrom({ options, value, onChange }) {
  const [search, setSearch] = useState('');
  const chosen = new Set(value);
  const query = search.trim().toLowerCase();
  const shown = options
    .filter(
      (d) =>
        chosen.has(d._id) ||
        !query ||
        d.name.toLowerCase().includes(query) ||
        d.code.toLowerCase().includes(query),
    )
    .sort((a, b) => Number(chosen.has(b._id)) - Number(chosen.has(a._id)));
  return (
    <fieldset className="staff-from">
      <legend>Staff come from these HR departments</legend>
      <small>
        Everyone whose home department is ticked sees all of this department&apos;s tickets and can
        pick one up. HR imports keep the list of people up to date.
      </small>
      <input
        type="search"
        placeholder="Find a department"
        aria-label="Find an HR department"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="check-list">
        {shown.map((d) => (
          <label key={d._id} className="check">
            <input
              type="checkbox"
              checked={chosen.has(d._id)}
              onChange={(e) =>
                onChange(e.target.checked ? [...value, d._id] : value.filter((id) => id !== d._id))
              }
            />
            {d.name} <small>({d.code})</small>
          </label>
        ))}
        {!shown.length && <small>No department matches.</small>}
      </div>
    </fieldset>
  );
}

function DepartmentDetail({ api, department, homeDepartments, notify, onChanged }) {
  const [form, setForm] = useState({
    name: department.name,
    receivesTickets: department.receivesTickets,
    active: department.active,
    serviceHours: department.serviceHours ?? '',
    escalationContact: department.escalationContact ?? '',
    staffDepartments: (department.staffDepartments ?? []).map((d) => d._id),
  });
  const [hours, setHours] = useState(() => ({
    mode: hoursMode(department.businessHours),
    value: initialHours(department.businessHours),
  }));
  const [history, setHistory] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get(`/departments/${department._id}/history`)
      .then(setHistory)
      .catch((err) => notify(err.message));
  }, [api, department, notify]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    notify('');
    try {
      await api.patch(`/departments/${department._id}`, {
        ...form,
        businessHours: hoursValue(hours.mode, hours.value),
      });
      notify('Department saved.');
      onChanged();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="detail">
      <h3>
        {department.name} <small>({department.code})</small>
      </h3>
      <form onSubmit={save}>
        <div className="grid2">
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            Service hours
            <input
              value={form.serviceHours}
              placeholder="e.g. 24×7, or Mon–Sat 8:00–20:00"
              onChange={(e) => setForm({ ...form, serviceHours: e.target.value })}
            />
          </label>
          <label>
            Escalation contact
            <input
              value={form.escalationContact}
              onChange={(e) => setForm({ ...form, escalationContact: e.target.value })}
            />
          </label>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.receivesTickets}
            onChange={(e) => setForm({ ...form, receivesTickets: e.target.checked })}
          />
          Receives tickets (service department)
        </label>
        {form.receivesTickets && (
          <StaffFrom
            options={homeDepartments.filter((d) => d._id !== department._id)}
            value={form.staffDepartments}
            onChange={(staffDepartments) => setForm({ ...form, staffDepartments })}
          />
        )}
        {form.receivesTickets && (
          <HoursEditor
            legend="Working hours for SLA clocks (India time)"
            mode={hours.mode}
            hours={hours.value}
            allowDefault
            onChange={(mode, value) => setHours({ mode, value })}
          />
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={form.active}
            onChange={(e) => setForm({ ...form, active: e.target.checked })}
          />
          Active
        </label>
        <button disabled={busy}>Save department</button>
      </form>

      <h4>Change history</h4>
      {history && !history.history.length && <p>No changes recorded yet.</p>}
      <ul className="history">
        {history?.history.map((h) => (
          <li key={h._id}>
            {formatDate(h.at)} · <strong>{h.action.replace(/_/g, ' ').toLowerCase()}</strong> by{' '}
            {h.actor?.name ?? 'system'}
            {h.changes && <small> · {Object.keys(h.changes).join(', ')}</small>}
            {h.reason && <small> · {h.reason}</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DepartmentsPage({ api, notify }) {
  const [departments, setDepartments] = useState([]);
  const [filter, setFilter] = useState('receiving');
  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState({ code: '', name: '', receivesTickets: true });
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    api
      .get('/departments')
      .then(setDepartments)
      .catch((err) => notify(err.message));
  }, [api, notify, version]);

  async function create(event) {
    event.preventDefault();
    notify('');
    try {
      const created = await api.post('/departments', draft);
      setDraft({ code: '', name: '', receivesTickets: true });
      setSelectedId(created._id);
      notify(`Department ${created.name} created.`);
      reload();
    } catch (err) {
      notify(err.message);
    }
  }

  const shown = departments.filter((d) =>
    filter === 'receiving' ? d.receivesTickets : filter === 'home' ? !d.receivesTickets : true,
  );
  const selected = departments.find((d) => d._id === selectedId);

  return (
    <section className="panel">
      <h2>Departments &amp; staff</h2>
      <p>
        Service departments receive tickets. Their staff are the employees of the department itself
        and of the HR departments you tick for each one: they all see its tickets, and any of them
        can pick one up and resolve it. A service department needs at least one active staff member,
        or its tickets wait in triage. Home departments come from the HR file and identify where
        staff work.
      </p>
      <details>
        <summary>Add a department</summary>
        <form className="inline" onSubmit={create}>
          <label>
            Code
            <input
              required
              value={draft.code}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
            />
          </label>
          <label>
            Name
            <input
              required
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.receivesTickets}
              onChange={(e) => setDraft({ ...draft, receivesTickets: e.target.checked })}
            />
            Receives tickets
          </label>
          <button>Add</button>
        </form>
      </details>

      {selected && (
        <Reveal key={selected._id} onClose={() => setSelectedId(null)}>
          <DepartmentDetail
            key={`${selected._id}-${selected.updatedAt}`}
            api={api}
            department={selected}
            homeDepartments={departments.filter((d) => d.active && !d.receivesTickets)}
            notify={notify}
            onChanged={reload}
          />
        </Reveal>
      )}

      <label className="narrow">
        Show
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="receiving">Service departments</option>
          <option value="home">Home departments only</option>
          <option value="all">All</option>
        </select>
      </label>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Categories</th>
              <th>Open tickets</th>
              <th>Staff</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d._id} aria-selected={d._id === selectedId}>
                <td>
                  <button type="button" className="link" onClick={() => setSelectedId(d._id)}>
                    {d.code}
                  </button>
                </td>
                <td>
                  {d.name}
                  {!d.active && <small> (inactive)</small>}
                </td>
                <td>{d.activeCategories}</td>
                <td>{d.openTickets}</td>
                <td className={d.receivesTickets && !d.activeStaff ? 'warn' : ''}>
                  {d.activeStaff}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
