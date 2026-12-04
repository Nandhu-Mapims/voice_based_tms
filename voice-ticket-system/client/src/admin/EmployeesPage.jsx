import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

function SignInSupport({ api, employee, notify, onChanged }) {
  const [issued, setIssued] = useState(null);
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
  const issue = () =>
    run(async () => {
      setIssued(await api.post(`/employees/${employee._id}/access-code`, {}));
      onChanged();
    });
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
        <dt>Account</dt>
        <dd>
          {employee.activated
            ? `Activated${employee.activatedAt ? ` ${formatDate(employee.activatedAt)}` : ''}`
            : 'Not activated yet'}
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
        <dt>Unused code</dt>
        <dd>
          {employee.accessCode
            ? `${employee.accessCode.purpose === 'ACTIVATE' ? 'Activation' : 'Reset'} code, expires ${formatDate(employee.accessCode.expiresAt)}, ${employee.accessCode.attempts} wrong tries`
            : 'None'}
        </dd>
      </dl>
      {issued && (
        <div className="callout" role="status">
          <p>
            Give this code to {employee.name} in person or by phone. It is shown only once and
            expires {formatDate(issued.expiresAt)}.
          </p>
          <p className="code">{issued.code}</p>
        </div>
      )}
      {employee.active && (
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={issue}>
            {employee.activated ? 'Issue password reset code' : 'Issue activation code'}
          </button>
        </div>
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
            ` (${employee.phoneVerified ? `verified by ${employee.phoneVerifiedBy === 'SELF' ? 'the employee' : 'admin'}` : 'not verified'}, from ${employee.phoneSource === 'ADMIN' ? 'admin' : 'HR file'})`}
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
        <dt>Open tickets held</dt>
        <dd>{employee.openTickets}</dd>
      </dl>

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
              <option value="EMPLOYEE">Employee (HoD role follows department posts)</option>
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
              ? `Deactivated. ${result.ticketsMoved ?? 0} open ticket(s) moved to a backup or triage.`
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

      <h4>HoD posts</h4>
      {!employee.assignments.length && <p>None.</p>}
      <ul>
        {employee.assignments.map((a) => (
          <li key={a._id}>
            {a.role === 'PRIMARY' ? 'HoD' : 'Backup HoD'} of {a.department?.name} ·{' '}
            {formatDate(a.effectiveFrom)} – {a.effectiveTo ? formatDate(a.effectiveTo) : 'now'}
          </li>
        ))}
      </ul>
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

export function EmployeesPage({ api, notify }) {
  const [filters, setFilters] = useState({ q: '', status: 'active', page: 1 });
  const [draft, setDraft] = useState({ q: '', status: 'active' });
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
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
      <h2>Employees</h2>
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
      {selected && (
        <EmployeeDetail
          key={selected}
          api={api}
          id={selected}
          notify={notify}
          onChanged={() => setVersion((v) => v + 1)}
        />
      )}
    </section>
  );
}
