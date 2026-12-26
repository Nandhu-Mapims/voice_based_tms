import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { Reveal } from '../pages/common.jsx';
import { RatingSummary } from '../pages/Ratings.jsx';
import { translator } from '../i18n.js';

// Admin screens are in English.
const english = translator('en');

function SignInSupport({ api, employee, notify, onChanged }) {
  const [resetReason, setResetReason] = useState('');
  const [reason, setReason] = useState('');
  const [mfaReason, setMfaReason] = useState('');
  const [busy, setBusy] = useState(false);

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
  const resetPassword = (event) => {
    event.preventDefault();
    run(async () => {
      await api.post(`/employees/${employee._id}/reset-password`, { reason: resetReason });
      setResetReason('');
      notify(
        `Password reset. ${employee.name} now signs in with the default password and must choose a new one.`,
      );
      onChanged();
    });
  };
  const resetTwoStep = (event) => {
    event.preventDefault();
    run(async () => {
      await api.post(`/employees/${employee._id}/reset-mfa`, { reason: mfaReason });
      setMfaReason('');
      notify('Two-step sign-in reset. They set it up again at their next sign-in.');
      onChanged();
    });
  };
  const unlock = (event) => {
    event.preventDefault();
    run(async () => {
      await api.post(`/employees/${employee._id}/unlock`, { reason });
      setReason('');
      notify('Account unlocked.');
      onChanged();
    });
  };

  return (
    <>
      <h4>Sign-in</h4>
      <dl className="facts">
        <dt>Password</dt>
        <dd>
          {employee.activated
            ? `Their own${employee.activatedAt ? ` (first set ${formatDate(employee.activatedAt)})` : ''}`
            : 'Default password: they must choose their own at the next sign-in'}
        </dd>
        {employee.locked && (
          <>
            <dt>Locked</dt>
            <dd className="warn">
              Until {formatDate(employee.lockedUntil)} (too many wrong passwords or codes)
            </dd>
          </>
        )}
        <dt>Two-step sign-in</dt>
        <dd>
          {employee.mfa?.enabledAt ? `On since ${formatDate(employee.mfa.enabledAt)}` : 'Off'}
        </dd>
      </dl>
      {!employee.defaultPasswordSet && (
        <p className="warn">
          No default password is configured on the server (DEFAULT_PASSWORD), so accounts without
          their own password cannot sign in.
        </p>
      )}
      {employee.active && employee.activated && employee.defaultPasswordSet && (
        <form className="inline" onSubmit={resetPassword}>
          <label>
            Reason for resetting the password (e.g. forgotten; confirm the person first)
            <input required value={resetReason} onChange={(e) => setResetReason(e.target.value)} />
          </label>
          <button disabled={busy}>Reset to default password</button>
        </form>
      )}
      {employee.locked && (
        <form className="inline" onSubmit={unlock}>
          <label>
            Reason for unlocking
            <input required value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button disabled={busy}>Unlock</button>
        </form>
      )}
      {employee.mfa?.enabledAt && (
        <form className="inline" onSubmit={resetTwoStep}>
          <label>
            Reason for resetting two-step sign-in (e.g. lost phone; confirm the person first)
            <input required value={mfaReason} onChange={(e) => setMfaReason(e.target.value)} />
          </label>
          <button disabled={busy}>Reset two-step sign-in</button>
        </form>
      )}
    </>
  );
}

function EmployeeDetail({ api, id, notify, onChanged }) {
  const [employee, setEmployee] = useState(null);
  const [form, setForm] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    api
      .get(`/employees/${id}`)
      .then((data) => {
        setEmployee(data);
        setForm({
          phone: data.phone ?? '',
          phoneVerified: Boolean(data.phoneVerified),
          email: data.email ?? '',
          designation: data.designation ?? '',
          role: data.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE',
        });
      })
      .catch((err) => notify(err.message));
  }, [api, id, notify, version]);

  async function save(body, done) {
    setBusy(true);
    notify('');
    try {
      const result = await api.patch(`/employees/${id}`, body);
      notify(done(result));
      setReason('');
      setVersion((v) => v + 1);
      onChanged();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!employee || !form) return <p>Loading…</p>;
  return (
    <div className="detail">
      <h3>
        {employee.name} <small>({employee.employeeId})</small>
      </h3>
      <dl className="facts">
        <dt>Status</dt>
        <dd>
          {employee.active ? 'Active' : `Inactive since ${formatDate(employee.deactivatedAt)}`}
        </dd>
        <dt>Home department</dt>
        <dd>{employee.department?.name ?? '—'}</dd>
        <dt>Role</dt>
        <dd>{employee.role}</dd>
        <dt>Mobile</dt>
        <dd>
          {employee.phone ?? '—'}
          {employee.phone &&
            ` (${employee.phoneVerified ? `verified by ${employee.phoneVerifiedBy === 'SELF' ? 'the employee' : 'admin'}` : 'not verified'}, from ${{ ADMIN: 'admin', SELF: 'the employee' }[employee.phoneSource] ?? 'HR file'})`}
        </dd>
        <dt>WhatsApp alerts</dt>
        <dd>
          {employee.whatsappOptOut
            ? 'Turned off by the employee'
            : employee.phone && employee.phoneVerified
              ? 'Receives them'
              : 'Not until the number is verified'}
        </dd>
        <dt>Source</dt>
        <dd>
          {employee.source?.system === 'HR_IMPORT'
            ? `HR import, last synced ${formatDate(employee.source.lastSyncedAt)}`
            : 'Created by admin'}
        </dd>
        <dt>Open tickets picked up</dt>
        <dd>{employee.openTickets}</dd>
      </dl>

      <section className="employee-ratings" aria-labelledby="employee-ratings-title">
        <h4 id="employee-ratings-title">Ratings from employees</h4>
        <p className="hint">Stars given when closing tickets this person resolved.</p>
        <RatingSummary t={english} ratings={employee.ratings} />
      </section>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          save(form, () => 'Employee saved.');
        }}
      >
        <div className="grid2">
          <label>
            Mobile number
            <input
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
          </label>
          <label>
            Email
            <input
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </label>
          <label>
            Designation
            <input
              value={form.designation}
              onChange={(e) => setForm({ ...form, designation: e.target.value })}
            />
          </label>
          <label>
            Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="EMPLOYEE">Employee</option>
              <option value="ADMIN">Admin</option>
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.phoneVerified}
              disabled={!form.phone || form.phone !== (employee.phone ?? '')}
              onChange={(e) => setForm({ ...form, phoneVerified: e.target.checked })}
            />
            Number verified: the employee confirmed WhatsApp messages reach it
          </label>
        </div>
        <button disabled={busy}>Save changes</button>
      </form>

      <form
        className="inline"
        onSubmit={(event) => {
          event.preventDefault();
          save({ active: !employee.active, reason }, (result) =>
            employee.active
              ? `Deactivated. ${result.ticketsMoved ?? 0} picked-up ticket(s) handed back to their departments.`
              : 'Reactivated.',
          );
        }}
      >
        <label>
          Reason
          <input required value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <button className={employee.active ? 'danger' : ''} disabled={busy}>
          {employee.active ? 'Deactivate' : 'Reactivate'}
        </button>
      </form>

      <SignInSupport
        api={api}
        employee={employee}
        notify={notify}
        onChanged={() => setVersion((v) => v + 1)}
      />

      <h4>History</h4>
      <ul className="history">
        {employee.history.map((h) => (
          <li key={h._id}>
            <strong>{h.action.replaceAll('_', ' ').toLowerCase()}</strong> · {formatDate(h.at)} ·{' '}
            {h.actor?.name ?? 'system'}
            {h.reason && ` · ${h.reason}`}
            {h.changes && (
              <small>
                {' '}
                {Object.entries(h.changes)
                  .map(([field, change]) => `${field}: ${change.from ?? '—'} → ${change.to ?? '—'}`)
                  .join('; ')}
              </small>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const NEW_EMPLOYEE = {
  employeeId: '',
  name: '',
  department: '',
  designation: '',
  phone: '',
  email: '',
  role: 'EMPLOYEE',
};

/** Someone the HR file does not have yet. They sign in with the default password. */
function AddEmployee({ api, notify, onAdded, onCancel }) {
  const [form, setForm] = useState(NEW_EMPLOYEE);
  const [departments, setDepartments] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  useEffect(() => {
    api
      .get('/departments')
      .then((list) => setDepartments(list.filter((d) => d.active !== false)))
      .catch((err) => setError(err.message));
  }, [api]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = Object.fromEntries(
        Object.entries(form).filter(([key, value]) => key === 'role' || value.trim() !== ''),
      );
      const created = await api.post('/employees', body);
      notify(
        `Added ${form.name.trim()} (${created.employeeId}). They sign in with their employee ID and the default password, then choose their own.`,
      );
      onAdded(created.id);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form className="detail add-employee" onSubmit={submit} aria-labelledby="add-employee-title">
      <h3 id="add-employee-title">Add employee</h3>
      <div className="grid2">
        <label>
          Employee ID
          <input
            required
            autoFocus
            maxLength={64}
            value={form.employeeId}
            onChange={set('employeeId')}
          />
        </label>
        <label>
          Name
          <input required maxLength={200} value={form.name} onChange={set('name')} />
        </label>
        <label>
          Home department
          <select value={form.department} onChange={set('department')}>
            <option value="">None</option>
            {departments.map((d) => (
              <option key={d._id} value={d._id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Designation
          <input maxLength={200} value={form.designation} onChange={set('designation')} />
        </label>
        <label>
          Mobile (optional)
          <input
            type="tel"
            inputMode="tel"
            placeholder="10-digit mobile"
            value={form.phone}
            onChange={set('phone')}
          />
        </label>
        <label>
          Email (optional)
          <input type="email" value={form.email} onChange={set('email')} />
        </label>
        <label>
          Role
          <select value={form.role} onChange={set('role')}>
            <option value="EMPLOYEE">Employee</option>
            <option value="ADMIN">Admin</option>
          </select>
        </label>
      </div>
      <small>
        No password is needed: they sign in with the default password and must choose their own
        straight away. The home department decides which service departments they are staff of.
      </small>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button disabled={busy}>{busy ? 'Adding…' : 'Add employee'}</button>
      </div>
    </form>
  );
}

export function EmployeesPage({ api, notify }) {
  const [filters, setFilters] = useState({ q: '', status: 'active', page: 1 });
  const [draft, setDraft] = useState({ q: '', status: 'active' });
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams({
      q: filters.q,
      status: filters.status,
      page: String(filters.page),
    });
    api
      .get(`/employees?${params}`)
      .then(setResult)
      .catch((err) => notify(err.message));
  }, [api, filters, notify, version]);

  const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  return (
    <section className="panel">
      <div className="row">
        <h2>Employees</h2>
        {!adding && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setSelected(null);
              notify('');
            }}
          >
            Add employee
          </button>
        )}
      </div>
      {adding && (
        <AddEmployee
          api={api}
          notify={notify}
          onCancel={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            setSelected(id);
            setVersion((v) => v + 1);
          }}
        />
      )}
      <form
        className="inline"
        onSubmit={(event) => {
          event.preventDefault();
          setFilters({ ...draft, page: 1 });
        }}
      >
        <label>
          Search
          <input
            value={draft.q}
            placeholder="Employee ID or name"
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        <label>
          Status
          <select
            value={draft.status}
            onChange={(e) => setDraft({ ...draft, status: e.target.value })}
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="all">All</option>
          </select>
        </label>
        <button>Search</button>
      </form>

      {selected && (
        <Reveal key={selected} onClose={() => setSelected(null)}>
          <EmployeeDetail
            api={api}
            id={selected}
            notify={notify}
            onChanged={() => setVersion((v) => v + 1)}
          />
        </Reveal>
      )}

      {result && (
        <>
          <p>
            {result.total} employee(s). Page {result.page} of {pages}.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Name</th>
                  <th>Department</th>
                  <th>Role</th>
                  <th>Mobile</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((e) => (
                  <tr key={e._id} aria-selected={selected === e._id}>
                    <td>
                      <button type="button" className="link" onClick={() => setSelected(e._id)}>
                        {e.employeeId}
                      </button>
                    </td>
                    <td>{e.name}</td>
                    <td>{e.department?.name ?? '—'}</td>
                    <td>{e.role}</td>
                    <td>{e.phone ?? '—'}</td>
                    <td>{e.active ? 'Active' : 'Inactive'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <button
              className="secondary"
              disabled={filters.page <= 1}
              onClick={() => setFilters({ ...filters, page: filters.page - 1 })}
            >
              Previous
            </button>
            <button
              className="secondary"
              disabled={filters.page >= pages}
              onClick={() => setFilters({ ...filters, page: filters.page + 1 })}
            >
              Next
            </button>
          </div>
        </>
      )}
    </section>
  );
}
