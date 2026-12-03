import { useEffect, useRef, useState } from 'react';
import { formatDate } from '../api.js';

const hasOwner = (department) => department.hod?.active || department.backupHod?.active;

export function TicketsPage({ api, user, notify }) {
  const [tickets, setTickets] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [form, setForm] = useState({ description: '', location: '' });
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [version, setVersion] = useState(0);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const isAdmin = user.role === 'ADMIN';
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    api
      .get('/tickets')
      .then(setTickets)
      .catch((err) => notify(err.message));
    if (isAdmin)
      api
        .get('/departments?receiving=true')
        .then((list) => setDepartments(list.filter(hasOwner)))
        .catch((err) => notify(err.message));
  }, [api, isAdmin, notify, version]);

  async function run(action) {
    setBusy(true);
    notify('');
    try {
      await action();
      reload();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      if (!mimeType)
        throw new Error(
          'Voice recording is not supported in this browser. Please type your issue.',
        );
      const chunks = [];
      recorderRef.current = new MediaRecorder(streamRef.current, { mimeType });
      recorderRef.current.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorderRef.current.onstop = async () => {
        streamRef.current?.getTracks().forEach((track) => track.stop());
        setRecording(false);
        setBusy(true);
        try {
          const data = new FormData();
          data.append('audio', new Blob(chunks, { type: 'audio/webm' }), 'ticket.webm');
          const result = await api.post('/transcribe', data);
          setForm((current) => ({ ...current, description: result.transcript }));
          notify('Please review the transcript before submitting.');
        } catch (err) {
          notify(err.message);
        } finally {
          setBusy(false);
        }
      };
      recorderRef.current.start();
      setRecording(true);
      notify('Recording…');
    } catch (err) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      notify(err.message);
    }
  }

  const submit = (event) => {
    event.preventDefault();
    run(async () => {
      const ticket = await api.post('/tickets', form);
      setForm({ description: '', location: '' });
      notify(
        `Ticket ${ticket.number} submitted: ${ticket.routing === 'AUTO' ? 'assigned to HoD' : 'awaiting department review'}.`,
      );
    });
  };
  const changeStatus = (ticket, status) =>
    run(() => api.patch(`/tickets/${ticket._id}/status`, { status }));
  const route = (ticket, departmentId) =>
    departmentId && run(() => api.patch(`/tickets/${ticket._id}/route`, { departmentId }));

  return (
    <>
      <section className="panel">
        <h2>Raise a ticket</h2>
        <p>Describe the issue by voice or type it. Review the text before submission.</p>
        <div className="voice">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={recording ? () => recorderRef.current.stop() : startRecording}
          >
            {recording ? '■ Stop recording' : '● Record issue'}
          </button>
          <span>Voice transcription is editable.</span>
        </div>
        <form onSubmit={submit}>
          <label>
            Issue description
            <textarea
              required
              minLength="10"
              maxLength="5000"
              rows="4"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </label>
          <label>
            Location / unit (optional)
            <input
              maxLength="200"
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
            />
          </label>
          <button disabled={busy || recording}>Submit ticket</button>
        </form>
      </section>
      <section className="panel">
        <div className="row">
          <h2>{isAdmin ? 'All tickets' : 'My tickets'}</h2>
          <button className="secondary" disabled={busy} onClick={reload}>
            Refresh
          </button>
        </div>
        {!tickets.length && <p>No tickets yet.</p>}
        <div className="tickets">
          {tickets.map((ticket) => (
            <article key={ticket._id} className="ticket">
              <div className="row">
                <strong>{ticket.number}</strong>
                <span className="badge">{ticket.status.replaceAll('_', ' ')}</span>
              </div>
              <p>{ticket.description}</p>
              <small>
                Department: {ticket.department?.name || 'Awaiting review'} · Raised by:{' '}
                {ticket.requester?.name || 'Employee'} · {formatDate(ticket.createdAt)}
              </small>
              <div className="actions">
                {isAdmin && ticket.status === 'TRIAGE' && (
                  <select
                    aria-label="Assign department"
                    defaultValue=""
                    onChange={(e) => route(ticket, e.target.value)}
                  >
                    <option value="">Assign department…</option>
                    {departments.map((d) => (
                      <option key={d._id} value={d._id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                )}
                {(user.role === 'HOD' || isAdmin) && ticket.status === 'ASSIGNED' && (
                  <button disabled={busy} onClick={() => changeStatus(ticket, 'IN_PROGRESS')}>
                    Start work
                  </button>
                )}
                {(user.role === 'HOD' || isAdmin) && ticket.status === 'IN_PROGRESS' && (
                  <button disabled={busy} onClick={() => changeStatus(ticket, 'RESOLVED')}>
                    Mark resolved
                  </button>
                )}
                {ticket.status === 'RESOLVED' && ticket.requester?._id === user.id && (
                  <button disabled={busy} onClick={() => changeStatus(ticket, 'CLOSED')}>
                    Confirm closure
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
