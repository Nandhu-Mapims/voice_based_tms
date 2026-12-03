import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const API = import.meta.env.VITE_API_URL || '';

async function apiRequest(path, init, auth) {
  const headers = {
    ...(init.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
  };
  const response = await fetch(`${API}/api${path}`, {
    ...init,
    headers: { ...headers, ...init.headers },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

async function loadTickets(auth, role) {
  const tickets = await apiRequest('/tickets', {}, auth);
  const departments = role === 'ADMIN' ? (await apiRequest('/masters', {}, auth)).departments : [];
  return { tickets, departments };
}

function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('ticket_token') || '');
  const [user, setUser] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [form, setForm] = useState({ employeeId: '', password: '', description: '', location: '' });
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState('');
  const recorderRef = useRef(null);
  const streamRef = useRef(null);

  const request = (path, init = {}, auth = token) => apiRequest(path, init, auth);
  function showTickets(data) {
    setTickets(data.tickets);
    setDepartments(data.departments);
  }
  async function refresh() {
    showTickets(await loadTickets(token, user?.role));
  }
  useEffect(() => {
    if (!token) return;
    apiRequest('/me', {}, token)
      .then((me) => {
        setUser(me);
        loadTickets(token, me.role)
          .then((data) => {
            setTickets(data.tickets);
            setDepartments(data.departments);
          })
          .catch((err) => setMessage(err.message));
      })
      .catch(() => {
        sessionStorage.removeItem('ticket_token');
        setToken('');
      });
  }, [token]);
  async function login(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const result = await request(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ employeeId: form.employeeId, password: form.password }),
        },
        '',
      );
      sessionStorage.setItem('ticket_token', result.token);
      setToken(result.token);
      setUser(result.user);
    } catch (err) {
      setMessage(err.message);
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
          const result = await request('/transcribe', { method: 'POST', body: data });
          setForm((current) => ({ ...current, description: result.transcript }));
          setMessage('Please review the transcript before submitting.');
        } catch (err) {
          setMessage(err.message);
        } finally {
          setBusy(false);
        }
      };
      recorderRef.current.start();
      setRecording(true);
      setMessage('Recording…');
    } catch (err) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      setMessage(err.message);
    }
  }
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const ticket = await request('/tickets', {
        method: 'POST',
        body: JSON.stringify({ description: form.description, location: form.location }),
      });
      setForm((current) => ({ ...current, description: '', location: '' }));
      setMessage(
        `Ticket ${ticket.number} submitted: ${ticket.routing === 'AUTO' ? 'assigned to HoD' : 'awaiting department review'}.`,
      );
      await refresh();
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function changeStatus(ticket, status) {
    setBusy(true);
    setMessage('');
    try {
      await request(`/tickets/${ticket._id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await refresh();
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function route(ticket, departmentId) {
    if (!departmentId) return;
    setBusy(true);
    setMessage('');
    try {
      await request(`/tickets/${ticket._id}/route`, {
        method: 'PATCH',
        body: JSON.stringify({ departmentId }),
      });
      await refresh();
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (!token || !user)
    return (
      <main className="shell login">
        <h1>MAPIMS Helpdesk</h1>
        <p>Sign in with your employee account.</p>
        <form onSubmit={login}>
          <label>
            Employee ID
            <input
              required
              autoComplete="username"
              value={form.employeeId}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
            />
          </label>
          <label>
            Password
            <input
              required
              type="password"
              autoComplete="current-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <button disabled={busy}>Sign in</button>
        </form>
        {message && <p role="alert">{message}</p>}
      </main>
    );
  return (
    <main className="shell">
      <header>
        <div>
          <small>MAPIMS · Employee Support</small>
          <h1>Ticket Management</h1>
          <p>Welcome, {user.name}</p>
        </div>
        <button
          className="secondary"
          onClick={() => {
            sessionStorage.removeItem('ticket_token');
            setToken('');
            setUser(null);
          }}
        >
          Sign out
        </button>
      </header>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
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
          <h2>{user.role === 'ADMIN' ? 'All tickets' : 'My tickets'}</h2>
          <button
            className="secondary"
            disabled={busy}
            onClick={() => refresh().catch((err) => setMessage(err.message))}
          >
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
                {ticket.requester?.name || 'Employee'} ·{' '}
                {new Date(ticket.createdAt).toLocaleString()}
              </small>
              <div className="actions">
                {user.role === 'ADMIN' && ticket.status === 'TRIAGE' && (
                  <select
                    aria-label="Assign department"
                    defaultValue=""
                    onChange={(e) => route(ticket, e.target.value)}
                  >
                    <option value="">Assign department…</option>
                    {departments
                      .filter((d) => d.active && d.hod)
                      .map((d) => (
                        <option key={d._id} value={d._id}>
                          {d.name}
                        </option>
                      ))}
                  </select>
                )}
                {(user.role === 'HOD' || user.role === 'ADMIN') && ticket.status === 'ASSIGNED' && (
                  <button disabled={busy} onClick={() => changeStatus(ticket, 'IN_PROGRESS')}>
                    Start work
                  </button>
                )}
                {(user.role === 'HOD' || user.role === 'ADMIN') &&
                  ticket.status === 'IN_PROGRESS' && (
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
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
