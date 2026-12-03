import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { EmployeePicker } from './EmployeePicker.jsx';
import { HoursEditor, hoursMode, hoursValue, initialHours } from './HoursEditor.jsx';

const holder = (person) =>
  person ? `${person.name} (${person.employeeId})${person.active ? '' : ' — inactive'}` : 'None';

function HodEditor({ api, department, notify, onChanged }) {
  const [role, setRole] = useState('PRIMARY');
  const [picked, setPicked] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function apply(employee) {
    setBusy(true);
    notify('');
    try {
      const result = await api.put(`/departments/${department._id}/hod`, {
        role,
        employee,
        reason,
      });
      notify(
        `${role === 'PRIMARY' ? 'HoD' : 'Backup HoD'} ${employee ? 'assigned' : 'cleared'}. ` +
          `${result.ticketsMoved} open ticket(s) moved.`,
      );
      setPicked(null);
      setReason('');
      onChanged();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!department.receivesTickets) return <p>Turn on “Receives tickets” before assigning a HoD.</p>;
  return (
    <div className="hod-editor">
      <dl className="facts">
        <dt>HoD</dt>
        <dd>{holder(department.hod)}</dd>
        <dt>Backup HoD</dt>
        <dd>{holder(department.backupHod)}</dd>
      </dl>
      <p>
        Changes take effect now. Open tickets held by the person being replaced move to the new
        owner (HoD, else backup), or to triage if there is none.
      </p>
      <label>
        Post
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="PRIMARY">HoD</option>
          <option value="BACKUP">Backup HoD</option>
        </select>
      </label>
      <EmployeePicker api={api} onPick={setPicked} label="New holder" />
      {picked && (
        <p>
          Selected: <strong>{picked.name}</strong> ({picked.employeeId})
        </p>
      )}
      <label>
        Reason
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="actions">
        <button disabled={busy || !picked || !reason.trim()} onClick={() => apply(picked._id)}>
          Assign
        </button>
        <button className="secondary" disabled={busy || !reason.trim()} onClick={() => apply(null)}>
          Clear this post
        </button>
      </div>
    </div>
  );
}

function DepartmentDetail({ api, department, notify, onChanged }) {
  const [form, setForm] = useState({
    name: department.name,
    receivesTickets: department.receivesTickets,
    active: department.active,
    serviceHours: department.serviceHours ?? '',
    escalationContact: department.escalationContact ?? '',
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

      <h4>HoD and backup</h4>
      <HodEditor api={api} department={department} notify={notify} onChanged={onChanged} />

      <h4>Post history</h4>
      {history && !history.assignments.length && <p>No HoD has been assigned.</p>}
      <ul className="history">
        {history?.assignments.map((a) => (
          <li key={a._id}>
            <strong>{a.role === 'PRIMARY' ? 'HoD' : 'Backup'}</strong>: {a.employee?.name} (
            {a.employee?.employeeId}) · {formatDate(a.effectiveFrom)} –{' '}
            {a.effectiveTo ? formatDate(a.effectiveTo) : 'now'}
            {a.reason && <small> · {a.reason}</small>}
            {a.endReason && <small> · ended: {a.endReason}</small>}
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
      <h2>Departments &amp; HoDs</h2>
      <p>
        Service departments receive tickets and need an active HoD; a backup covers when the HoD is
        unavailable. Home departments come from the HR file and identify where staff work.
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
              <th>HoD</th>
              <th>Backup</th>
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
                <td className={d.receivesTickets && !d.hod?.active ? 'warn' : ''}>
                  {d.receivesTickets ? holder(d.hod) : '—'}
                </td>
                <td>{d.receivesTickets ? holder(d.backupHod) : '—'}</td>
                <td>{d.activeCategories}</td>
                <td>{d.openTickets}</td>
                <td>{d.activeStaff}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected && (
        <DepartmentDetail
          key={`${selected._id}-${selected.updatedAt}`}
          api={api}
          department={selected}
          notify={notify}
          onChanged={reload}
        />
      )}
    </section>
  );
}
