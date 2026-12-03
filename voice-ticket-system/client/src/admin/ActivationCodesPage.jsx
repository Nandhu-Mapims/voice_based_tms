import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

// Printable one-time codes for employees who have not activated their accounts yet.
export function ActivationCodesPage({ api, notify }) {
  const [departments, setDepartments] = useState([]);
  const [department, setDepartment] = useState('');
  const [pending, setPending] = useState(null);
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get('/departments')
      .then((list) => setDepartments(list.filter((d) => d.activeStaff > 0)))
      .catch((err) => notify(err.message));
  }, [api, notify]);

  useEffect(() => {
    const params = new URLSearchParams({ status: 'active', account: 'pending' });
    if (department) params.set('department', department);
    let current = true;
    api
      .get(`/employees?${params}`)
      .then((result) => current && setPending({ department, total: result.total }))
      .catch((err) => notify(err.message));
    return () => {
      current = false;
    };
  }, [api, department, notify]);

  async function issue() {
    setBusy(true);
    notify('');
    try {
      const result = await api.post('/employees/access-codes', {
        department: department || undefined,
        reason: 'Printed activation codes',
      });
      setCodes(result.codes);
      notify(`${result.codes.length} code(s) issued. Print them now: they are not shown again.`);
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  const count = pending?.department === department ? pending.total : null;
  return (
    <section className="panel">
      <h2>Activation codes</h2>
      <p>
        Employees from the HR import have no password. Give each one a one-time code; they open{' '}
        <strong>“Set a password with a code”</strong> on the sign-in page, enter their employee ID
        and the code, and choose a password. Codes expire, allow five wrong tries, and are shown
        only once. For a single employee, or a forgotten password, use the employee’s page.
      </p>
      <div className="inline">
        <label>
          Home department
          <select value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d._id} value={d._id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <button disabled={busy || !count} onClick={issue}>
          Issue codes for {count ?? '…'} employee(s)
        </button>
      </div>
      <small>Issuing replaces any earlier unused code for the same employees.</small>

      {codes?.length > 0 && (
        <div className="print-area">
          <div className="row no-print">
            <h3>Codes to hand out</h3>
            <button className="secondary" onClick={() => window.print()}>
              Print
            </button>
          </div>
          <ul className="slips">
            {codes.map((c) => (
              <li key={c.employeeId} className="slip">
                <strong>{c.name}</strong>
                <span>
                  Employee ID: {c.employeeId}
                  {c.department && ` · ${c.department}`}
                </span>
                <span className="code">{c.code}</span>
                <small>
                  Use by {formatDate(c.expiresAt)}. Open the helpdesk, choose “Set a password with a
                  code”. Keep this slip private.
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
