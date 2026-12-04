// Admin notifications: WhatsApp switch and templates, the delivery dashboard, failed deliveries
// with retry, and contact health (who would miss WhatsApp alerts). In-app alerts always work.
import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';
import { EmployeePicker } from './EmployeePicker.jsx';

const KIND_LABELS = {
  RECEIPT: 'Submission receipt (to the employee)',
  ASSIGNED: 'Ticket assigned (to the HoD)',
  DELEGATED: 'Work delegated (to staff)',
  SENT_TO_DEPARTMENT: 'Sent to a department (to the employee)',
  TRANSFER_REQUESTED: 'Transfer requested (to the receiving HoD)',
  TRANSFER_DECLINED: 'Transfer declined (to the requesting HoD)',
  INFO_REQUESTED: 'Question for the employee',
  INFO_ADDED: 'Employee added information (to the department)',
  REPLY: 'Update from the department (to the employee)',
  WORK_STARTED: 'Work started (to the employee)',
  RESOLVED: 'Resolved, please confirm (to the employee)',
  REOPENED: 'Reopened (to the department)',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
  SLA_WARNING: 'Resolution target near (to the department)',
  ESCALATED: 'Escalated (owner, backup HoD or admins)',
};

const STATUS_LABELS = {
  PENDING: 'Waiting to send',
  SENDING: 'Sending',
  UNCERTAIN: 'Outcome unknown',
  ACCEPTED: 'Accepted by WATI',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
  SKIPPED: 'Not sent',
};
const LIST_STATUSES = ['FAILED', 'UNCERTAIN', 'SKIPPED', 'PENDING', 'ACCEPTED', 'DELIVERED'];
const RETRYABLE = ['FAILED', 'UNCERTAIN', 'SKIPPED'];

const SKIP_LABELS = {
  OPTED_OUT: 'Employee opted out',
  NO_NUMBER: 'No mobile number',
  NUMBER_NOT_VERIFIED: 'Number not verified',
  WHATSAPP_OFF: 'WhatsApp was switched off',
};

const CONTACT_LABELS = {
  OK: 'Ready',
  NO_NUMBER: 'No mobile number',
  NUMBER_NOT_VERIFIED: 'Number not verified',
  OPTED_OUT: 'Opted out',
  INACTIVE: 'Inactive',
};

function Overview({ overview, days, onDays }) {
  const { whatsapp, byStatus, skipped, inApp } = overview;
  const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
  return (
    <>
      <dl className="facts">
        <dt>WATI connection</dt>
        <dd>
          {whatsapp.configured
            ? 'Configured on the server'
            : 'Not configured (WATI_API_URL and WATI_API_TOKEN are not set)'}
        </dd>
        <dt>Delivery reports</dt>
        <dd>
          {whatsapp.webhookConfigured
            ? 'Webhook configured (see the operations runbook for the URL)'
            : 'No webhook token: delivery stays at "Accepted by WATI"'}
        </dd>
        <dt>Ticket links in messages</dt>
        <dd>{whatsapp.publicAppUrl ?? 'APP_PUBLIC_URL is not set: messages carry no link'}</dd>
        {whatsapp.pausedUntil && (
          <>
            <dt>Sending paused</dt>
            <dd>
              WATI refused the API token. Sending resumes at {formatDate(whatsapp.pausedUntil)}.
            </dd>
          </>
        )}
      </dl>
      <label className="inline-label">
        Period{' '}
        <select value={days} onChange={(e) => onDays(Number(e.target.value))}>
          <option value={1}>Last 24 hours</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
        </select>
      </label>
      <div className="table-wrap">
        <table>
          <caption>WhatsApp messages created in the period ({total})</caption>
          <thead>
            <tr>
              <th>Status</th>
              <th>Messages</th>
            </tr>
          </thead>
          <tbody>
            {Object.keys(STATUS_LABELS).map((status) => (
              <tr key={status}>
                <td>{STATUS_LABELS[status]}</td>
                <td>{byStatus[status] ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {Object.keys(skipped).length > 0 && (
        <p>
          Not sent because:{' '}
          {Object.entries(skipped)
            .map(([reason, n]) => `${SKIP_LABELS[reason] ?? reason} (${n})`)
            .join(', ')}
          .
        </p>
      )}
      <p>
        In-app alerts: {inApp.sent} created, {inApp.read} read.{' '}
        {overview.acceptedNoReport > 0 &&
          `${overview.acceptedNoReport} WhatsApp message(s) accepted more than a day ago have no delivery report. `}
        {overview.unmatchedReports > 0 &&
          `${overview.unmatchedReports} delivery report(s) did not match any message.`}
      </p>
    </>
  );
}

function SettingsForm({ api, overview, notify, onSaved }) {
  const [form, setForm] = useState(() => ({
    whatsappEnabled: overview.settings.whatsappEnabled,
    templates: { ...overview.settings.templates },
  }));
  // Who hears about level-2 escalations; none named means every admin.
  const [contacts, setContacts] = useState(overview.escalationContacts ?? []);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    notify('');
    try {
      await api.put('/notifications/admin/settings', {
        settings: { ...form, escalationContacts: contacts.map((c) => c._id) },
        reason,
      });
      setReason('');
      notify('Notification settings saved.');
      onSaved();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h4>Escalation contacts</h4>
      <p>
        A missed resolution target (level 2) alerts the owner and these people. With nobody named,
        every admin is alerted. A missed response target (level 1) always goes to the
        department&apos;s backup HoD.
      </p>
      {contacts.length ? (
        <ul>
          {contacts.map((c) => (
            <li key={c._id}>
              {c.name} ({c.employeeId}){c.active === false && ' · inactive'}{' '}
              <button
                type="button"
                className="link"
                onClick={() => setContacts(contacts.filter((x) => x._id !== c._id))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          <small>Nobody named: all admins.</small>
        </p>
      )}
      <EmployeePicker
        api={api}
        label="Add an escalation contact"
        onPick={(e) =>
          !contacts.some((c) => c._id === e._id) &&
          setContacts([...contacts, { _id: e._id, name: e.name, employeeId: e.employeeId }])
        }
      />
      <h4>WhatsApp</h4>
      <form onSubmit={save}>
        <p>
          Name a template only after WATI shows it as approved. Each template must use the
          parameters <code>ticket_number</code>, <code>department</code> and <code>link</code>, and
          nothing from the issue itself. A kind without a template is shown in the app only.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={form.whatsappEnabled}
            disabled={!overview.whatsapp.configured && !form.whatsappEnabled}
            onChange={(e) => setForm({ ...form, whatsappEnabled: e.target.checked })}
          />
          Send WhatsApp messages
        </label>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Alert</th>
                <th>Approved WATI template name</th>
              </tr>
            </thead>
            <tbody>
              {overview.kinds.map(({ kind, whatsappOnly }) => (
                <tr key={kind}>
                  <td>
                    {KIND_LABELS[kind] ?? kind}
                    {whatsappOnly && <small> (WhatsApp only)</small>}
                  </td>
                  <td>
                    <input
                      aria-label={`Template for ${KIND_LABELS[kind] ?? kind}`}
                      pattern="[a-z0-9_]+"
                      maxLength={512}
                      value={form.templates[kind] ?? ''}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          templates: { ...form.templates, [kind]: e.target.value },
                        })
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <label>
          Reason for the change (recorded in the audit log)
          <input
            required
            minLength={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="actions">
          <button disabled={busy}>Save notification settings</button>
        </div>
      </form>
    </>
  );
}

function Deliveries({ api, notify, onChanged }) {
  const [status, setStatus] = useState('FAILED');
  const [rows, setRows] = useState(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get(`/notifications/admin/deliveries?status=${status}`)
      .then(setRows)
      .catch((err) => notify(err.message));
  }, [api, notify, status, version]);

  async function retry(row) {
    setBusy(true);
    notify('');
    try {
      await api.post(`/notifications/admin/deliveries/${row._id}/retry`);
      notify(`Ticket ${row.ticketNumber}: the message will be sent again shortly.`);
      setVersion((v) => v + 1);
      onChanged();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label className="inline-label">
        Show{' '}
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {LIST_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      {rows && !rows.length && <p>No messages with this status.</p>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Ticket</th>
                <th>Alert</th>
                <th>Recipient</th>
                <th>Attempts</th>
                <th>Problem</th>
                <th>Updated</th>
                <th>
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row._id}>
                  <td>
                    <a href={`#/ticket/${row.ticket}`}>{row.ticketNumber}</a>
                  </td>
                  <td>{KIND_LABELS[row.kind] ?? row.kind}</td>
                  <td>
                    {row.recipient?.name ?? '—'}
                    {row.to && <small> · {row.to}</small>}
                  </td>
                  <td>{row.attempts}</td>
                  <td>
                    {SKIP_LABELS[row.error] ??
                      row.error ??
                      (row.provider?.status ? `WATI: ${row.provider.status}` : '—')}
                  </td>
                  <td>{formatDate(row.updatedAt)}</td>
                  <td>
                    {RETRYABLE.includes(row.status) && (
                      <button className="secondary" disabled={busy} onClick={() => retry(row)}>
                        Send again
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Contacts({ api, notify }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api
      .get('/notifications/admin/contacts')
      .then(setData)
      .catch((err) => notify(err.message));
  }, [api, notify]);
  if (!data) return <p>Loading…</p>;
  const person = (p) =>
    p ? (
      <>
        {p.name} <small>({p.employeeId})</small>: {CONTACT_LABELS[p.state]}
      </>
    ) : (
      '—'
    );
  const { employees } = data;
  return (
    <>
      <p>
        {employees.active} active employees: {employees.verified} with a verified number,{' '}
        {employees.noNumber} without a number, {employees.optedOut} opted out. Numbers are verified
        by the employee on My account, or by an admin on the Employees page.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Department</th>
              <th>HoD</th>
              <th>Backup HoD</th>
            </tr>
          </thead>
          <tbody>
            {data.departments.map((d) => (
              <tr key={d._id}>
                <td>{d.name}</td>
                <td>{person(d.hod)}</td>
                <td>{person(d.backupHod)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function NotificationsPage({ api, notify }) {
  const [days, setDays] = useState(7);
  const [overview, setOverview] = useState(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    api
      .get(`/notifications/admin/overview?days=${days}`)
      .then(setOverview)
      .catch((err) => notify(err.message));
  }, [api, notify, days, version]);

  if (!overview) return <section className="panel">…</section>;
  return (
    <>
      <section className="panel">
        <h2>Notifications</h2>
        <p>
          Everyone gets alerts in the helpdesk app. WhatsApp messages are extra: they are sent by
          the worker through WATI, carry only the ticket number, the department and a link, and a
          WATI outage only delays them. Restricted tickets show &quot;Helpdesk&quot; instead of the
          department.
        </p>
        <Overview overview={overview} days={days} onDays={setDays} />
      </section>
      <section className="panel">
        <h3>WhatsApp settings</h3>
        <SettingsForm
          key={JSON.stringify(overview.settings)}
          api={api}
          overview={overview}
          notify={notify}
          onSaved={reload}
        />
      </section>
      <section className="panel">
        <h3>WhatsApp deliveries</h3>
        <Deliveries api={api} notify={notify} onChanged={reload} />
      </section>
      <section className="panel">
        <h3>Contact health</h3>
        <Contacts api={api} notify={notify} />
      </section>
    </>
  );
}
