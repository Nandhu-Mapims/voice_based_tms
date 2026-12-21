// Admin SLA policy: response and resolution targets per priority, default working hours, and the
// closure rules. Changing it is a management decision, so a reason is required and audited.
import { useEffect, useState } from 'react';
import { PRIORITY_LABELS } from '../routing.jsx';
import { HoursEditor, hoursMode, hoursValue, initialHours } from './HoursEditor.jsx';

const PRIORITY_ORDER = ['URGENT', 'HIGH', 'NORMAL'];

const toForm = (policy) => ({
  targets: Object.fromEntries(
    PRIORITY_ORDER.map((p) => [
      p,
      {
        responseMinutes: String(policy.targets[p].responseMinutes),
        resolutionMinutes: String(policy.targets[p].resolutionMinutes),
      },
    ]),
  ),
  hoursMode: hoursMode(policy.defaultHours) === 'always' ? 'always' : 'custom',
  hours: initialHours(policy.defaultHours),
  autoClose: policy.autoCloseResolvedAfterDays ? String(policy.autoCloseResolvedAfterDays) : '',
  reopenWindowDays: String(policy.reopenWindowDays),
  warnAtPercent: String(policy.warnAtPercent),
});

const fromForm = (form) => ({
  targets: Object.fromEntries(
    PRIORITY_ORDER.map((p) => [
      p,
      {
        responseMinutes: Number(form.targets[p].responseMinutes),
        resolutionMinutes: Number(form.targets[p].resolutionMinutes),
      },
    ]),
  ),
  defaultHours: hoursValue(form.hoursMode, form.hours),
  autoCloseResolvedAfterDays: form.autoClose === '' ? null : Number(form.autoClose),
  reopenWindowDays: Number(form.reopenWindowDays),
  warnAtPercent: Number(form.warnAtPercent),
});

export function SlaPage({ api, notify }) {
  const [form, setForm] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get('/sla/policy')
      .then(({ policy }) => setForm(toForm(policy)))
      .catch((err) => notify(err.message));
  }, [api, notify]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    notify('');
    try {
      const { policy } = await api.put('/sla/policy', { policy: fromForm(form), reason });
      setForm(toForm(policy));
      setReason('');
      notify('SLA policy saved.');
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!form) return <section className="panel">…</section>;
  const setTarget = (priority, field, value) =>
    setForm({
      ...form,
      targets: { ...form.targets, [priority]: { ...form.targets[priority], [field]: value } },
    });

  return (
    <section className="panel">
      <h2>SLA policy</h2>
      <p>
        Targets count working minutes from the moment a department receives a ticket. The response
        clock stops at the first acknowledgement, reply or question; the resolution clock pauses
        while the ticket waits for the employee. A missed response target alerts the
        department&apos;s staff (level 1), a missed resolution target also alerts administrators
        (level 2). The starting values are placeholders: each service department must agree its real
        targets before the pilot. Categories can set their own targets, and departments their own
        working hours.
      </p>
      <p>
        A change applies to tickets as departments receive them, or when their priority or
        department changes; due times already set are not moved.
      </p>
      <form onSubmit={save}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Priority</th>
                <th>Response (minutes)</th>
                <th>Resolution (minutes)</th>
              </tr>
            </thead>
            <tbody>
              {PRIORITY_ORDER.map((p) => (
                <tr key={p}>
                  <td>{PRIORITY_LABELS[p]}</td>
                  {['responseMinutes', 'resolutionMinutes'].map((field) => (
                    <td key={field}>
                      <input
                        type="number"
                        min="1"
                        required
                        aria-label={`${PRIORITY_LABELS[p]} ${field === 'responseMinutes' ? 'response' : 'resolution'} minutes`}
                        value={form.targets[p][field]}
                        onChange={(e) => setTarget(p, field, e.target.value)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <HoursEditor
          legend="Default working hours (departments without their own)"
          mode={form.hoursMode}
          hours={form.hours}
          onChange={(mode, hours) => setForm({ ...form, hoursMode: mode, hours })}
        />
        <div className="grid2">
          <label>
            Warn the department when this share of the resolution time is used (%)
            <input
              type="number"
              min="50"
              max="95"
              required
              value={form.warnAtPercent}
              onChange={(e) => setForm({ ...form, warnAtPercent: e.target.value })}
            />
          </label>
          <label>
            Close resolved tickets automatically after (days; blank = never)
            <input
              type="number"
              min="1"
              max="60"
              value={form.autoClose}
              onChange={(e) => setForm({ ...form, autoClose: e.target.value })}
            />
          </label>
          <label>
            Employees may reopen a closed ticket for (days)
            <input
              type="number"
              min="0"
              max="90"
              required
              value={form.reopenWindowDays}
              onChange={(e) => setForm({ ...form, reopenWindowDays: e.target.value })}
            />
          </label>
        </div>
        <p>
          <small>
            Automatic closure stays off until management approves a number of days. Until then a
            resolved ticket waits for the employee to confirm.
          </small>
        </p>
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
          <button disabled={busy}>Save SLA policy</button>
        </div>
      </form>
    </section>
  );
}
