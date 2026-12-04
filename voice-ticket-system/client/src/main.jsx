import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from './api.js';
import { clearDraft } from './drafts.js';
import { storedLanguage, storeLanguage, translator } from './i18n.js';
import { ActivatePage, LanguagePicker, LoginPage } from './pages/SignIn.jsx';
import { NewTicketPage } from './pages/NewTicketPage.jsx';
import { MyTicketsPage, QueuePage } from './pages/TicketPages.jsx';
import { TicketDetailPage } from './pages/TicketDetailPage.jsx';
import { SlaPage } from './admin/SlaPage.jsx';
import { AlertsPage } from './pages/AlertsPage.jsx';
import { ReportsPage } from './pages/ReportsPage.jsx';
import { AuditPage } from './admin/AuditPage.jsx';
import { SettingsPage } from './admin/SettingsPage.jsx';
import { NotificationsPage } from './admin/NotificationsPage.jsx';
import { AccountPage } from './pages/AccountPage.jsx';
import { MfaRequiredPage } from './pages/TwoStep.jsx';
import { EmployeesPage } from './admin/EmployeesPage.jsx';
import { ActivationCodesPage } from './admin/ActivationCodesPage.jsx';
import { DepartmentsPage } from './admin/DepartmentsPage.jsx';
import { CategoriesPage } from './admin/CategoriesPage.jsx';
import { ImportPage } from './admin/ImportPage.jsx';
import { ExceptionsPage } from './admin/ExceptionsPage.jsx';
import { VoicePage } from './admin/VoicePage.jsx';
import { RoutingPage } from './admin/RoutingPage.jsx';
import './style.css';

const TOKEN_KEY = 'ticket_token';
const ALERT_POLL_MS = 60 * 1000;

const ADMIN_PAGES = [
  { id: 'employees', label: 'Employees', Page: EmployeesPage },
  { id: 'codes', label: 'Activation codes', Page: ActivationCodesPage },
  { id: 'departments', label: 'Departments & HoDs', Page: DepartmentsPage },
  { id: 'categories', label: 'Categories', Page: CategoriesPage },
  { id: 'routing', label: 'Routing', Page: RoutingPage },
  { id: 'sla', label: 'SLA', Page: SlaPage },
  { id: 'notifications', label: 'Notifications', Page: NotificationsPage },
  { id: 'import', label: 'HR import', Page: ImportPage },
  { id: 'exceptions', label: 'Exceptions', Page: ExceptionsPage },
  { id: 'voice', label: 'Voice', Page: VoicePage },
  { id: 'audit', label: 'Audit', Page: AuditPage },
  { id: 'settings', label: 'Settings', Page: SettingsPage },
];

/** "#/ticket/abc" → { page: 'ticket', param: 'abc' } */
function currentRoute() {
  const [page = '', param = ''] = window.location.hash.replace(/^#\/?/, '').split('/');
  return { page, param, key: window.location.hash };
}

function useLanguage() {
  const [language, setLanguage] = useState(storedLanguage);
  const t = useMemo(() => translator(language), [language]);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const choose = useCallback((code) => {
    storeLanguage(code);
    setLanguage(code);
  }, []);
  return [t, choose];
}

function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || '');
  const [user, setUser] = useState(null);
  const [route, setRoute] = useState(currentRoute);
  const [message, setMessage] = useState('');
  const [signInNotice, setSignInNotice] = useState('');
  const [unread, setUnread] = useState(0);
  const [alertsVersion, setAlertsVersion] = useState(0);
  const [t, setLanguage] = useLanguage();

  const endSession = useCallback((notice = '') => {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken('');
    setUser(null);
    setSignInNotice(notice);
  }, []);
  // The server ended the session (expiry, password change elsewhere, deactivation). The unsent
  // draft is kept so the employee can finish it after signing in again.
  const onUnauthorized = useCallback(() => endSession(t('sessionExpired')), [endSession, t]);
  const api = useMemo(() => createApi(token, onUnauthorized), [token, onUnauthorized]);

  const startSession = useCallback((newToken, newUser) => {
    sessionStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
    setUser(newUser);
    setSignInNotice('');
  }, []);

  // Signing out on purpose also removes the draft: ward computers are shared.
  const signOut = () => {
    clearDraft(user.employeeId);
    endSession();
  };

  useEffect(() => {
    const onHashChange = () => {
      setRoute(currentRoute());
      setMessage('');
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!token || user) return;
    api
      .get('/me')
      .then(setUser)
      .catch((err) => err.status !== 401 && endSession(err.message));
  }, [api, token, user, endSession]);

  // The unread count: on each page change, when alerts are read, and every minute.
  useEffect(() => {
    if (!token || !user || user.mfa?.setupNeeded) return undefined;
    let cancelled = false;
    const load = () =>
      api
        .get('/notifications/summary')
        .then((summary) => !cancelled && setUnread(summary.unread))
        .catch(() => {});
    load();
    const timer = setInterval(load, ALERT_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, token, user, route.key, alertsVersion]);

  if (!token)
    return route.page === 'activate' ? (
      <ActivatePage t={t} onLanguage={setLanguage} onSignedIn={startSession} />
    ) : (
      <LoginPage t={t} onLanguage={setLanguage} onSignedIn={startSession} notice={signInNotice} />
    );
  if (!user) return <p className="shell">…</p>;
  // An admin must set up two-step sign-in before anything else; the server refuses other calls.
  if (user.mfa?.setupNeeded)
    return (
      <MfaRequiredPage
        api={api}
        user={user}
        t={t}
        onSession={(newToken, newUser) => {
          window.location.hash = '#/account';
          startSession(newToken, newUser);
        }}
        onSignOut={signOut}
      />
    );

  const isAdmin = user.role === 'ADMIN';
  // Staff who are not HoDs get the queue while work is delegated to them.
  const hasQueue = isAdmin || user.role === 'HOD' || user.assignedOpen > 0;
  const nav = [
    { id: 'new', label: t('navNew') },
    { id: 'mine', label: t('navMine') },
    ...(hasQueue ? [{ id: 'queue', label: t('navQueue') }] : []),
    // The server decides the departments; a HoD role means at least one current post.
    ...(isAdmin || user.role === 'HOD' ? [{ id: 'reports', label: t('navReports') }] : []),
    { id: 'alerts', label: t('navAlerts'), count: unread },
    { id: 'account', label: t('navAccount') },
  ];
  const adminPage = isAdmin && ADMIN_PAGES.find((page) => page.id === route.page);
  const props = { api, user, t, notify: setMessage };

  let content;
  if (adminPage) content = <adminPage.Page {...props} />;
  else if (route.page === 'mine') content = <MyTicketsPage {...props} />;
  else if (route.page === 'queue') content = <QueuePage {...props} />;
  else if (route.page === 'reports' && (isAdmin || user.role === 'HOD'))
    content = <ReportsPage {...props} />;
  else if (route.page === 'alerts')
    content = <AlertsPage {...props} onAlertsRead={() => setAlertsVersion((v) => v + 1)} />;
  else if (route.page === 'ticket' && route.param)
    content = <TicketDetailPage {...props} id={route.param} />;
  else if (route.page === 'account') content = <AccountPage {...props} onSession={startSession} />;
  else content = <NewTicketPage {...props} />;
  const current = adminPage
    ? adminPage.id
    : (nav.find((item) => item.id === route.page)?.id ?? (route.page === 'ticket' ? '' : 'new'));

  return (
    <div className="shell">
      <header>
        <div>
          <small>{t('appName')}</small>
          <p className="who">
            {user.name} · {user.employeeId}
          </p>
        </div>
        <div className="header-actions">
          <LanguagePicker t={t} onChange={setLanguage} />
          <button className="secondary" onClick={signOut}>
            {t('signOut')}
          </button>
        </div>
      </header>
      <nav className="tabs" aria-label="Main">
        {nav.map((item) => (
          <a
            key={item.id}
            href={`#/${item.id}`}
            aria-current={current === item.id ? 'page' : undefined}
            aria-label={item.count ? t('alertsUnread', { n: item.count }) : undefined}
          >
            {item.label}
            {item.count > 0 && (
              <span className="count" aria-hidden="true">
                {item.count > 99 ? '99+' : item.count}
              </span>
            )}
          </a>
        ))}
      </nav>
      {isAdmin && (
        <nav className="tabs admin-tabs" aria-label="Administration">
          {ADMIN_PAGES.map((page) => (
            <a
              key={page.id}
              href={`#/${page.id}`}
              aria-current={current === page.id ? 'page' : undefined}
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
      <main key={route.key}>{content}</main>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
