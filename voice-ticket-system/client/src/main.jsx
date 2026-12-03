import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from './api.js';
import { TicketsPage } from './pages/TicketsPage.jsx';
import { EmployeesPage } from './admin/EmployeesPage.jsx';
import { DepartmentsPage } from './admin/DepartmentsPage.jsx';
import { CategoriesPage } from './admin/CategoriesPage.jsx';
import { ImportPage } from './admin/ImportPage.jsx';
import { ExceptionsPage } from './admin/ExceptionsPage.jsx';
import './style.css';

const ADMIN_PAGES = [
  { id: 'employees', label: 'Employees', Page: EmployeesPage },
  { id: 'departments', label: 'Departments & HoDs', Page: DepartmentsPage },
  { id: 'categories', label: 'Categories', Page: CategoriesPage },
  { id: 'import', label: 'HR import', Page: ImportPage },
  { id: 'exceptions', label: 'Exceptions', Page: ExceptionsPage },
];

const currentView = () => window.location.hash.replace(/^#\/?/, '') || 'tickets';

function Login({ onSignedIn }) {
  const [form, setForm] = useState({ employeeId: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const result = await createApi('').post('/auth/login', form);
      onSignedIn(result.token, result.user);
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell login">
      <h1>MAPIMS Helpdesk</h1>
      <p>Sign in with your employee account.</p>
      <form onSubmit={submit}>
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
}

function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('ticket_token') || '');
  const [user, setUser] = useState(null);
  const [view, setView] = useState(currentView);
  const [message, setMessage] = useState('');

  const signOut = useCallback(() => {
    sessionStorage.removeItem('ticket_token');
    setToken('');
    setUser(null);
  }, []);
  const api = useMemo(() => createApi(token, signOut), [token, signOut]);

  useEffect(() => {
    const onHashChange = () => {
      setView(currentView());
      setMessage('');
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!token) return;
    api
      .get('/me')
      .then(setUser)
      .catch(() => signOut());
  }, [api, token, signOut]);

  if (!token || !user)
    return (
      <Login
        onSignedIn={(newToken, newUser) => {
          sessionStorage.setItem('ticket_token', newToken);
          setToken(newToken);
          setUser(newUser);
        }}
      />
    );

  const isAdmin = user.role === 'ADMIN';
  const adminPage = isAdmin && ADMIN_PAGES.find((page) => page.id === view);
  const Page = adminPage ? adminPage.Page : TicketsPage;

  return (
    <main className="shell">
      <header>
        <div>
          <small>MAPIMS · Employee Support</small>
          <h1>Ticket Management</h1>
          <p>Welcome, {user.name}</p>
        </div>
        <button className="secondary" onClick={signOut}>
          Sign out
        </button>
      </header>
      {isAdmin && (
        <nav className="tabs" aria-label="Sections">
          {[{ id: 'tickets', label: 'Tickets' }, ...ADMIN_PAGES].map((page) => (
            <a
              key={page.id}
              href={`#/${page.id}`}
              aria-current={(adminPage ? adminPage.id : 'tickets') === page.id ? 'page' : undefined}
            >
              {page.label}
            </a>
          ))}
        </nav>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <Page key={view} api={api} user={user} notify={setMessage} />
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
