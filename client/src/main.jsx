import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from './api.js';
import { watchTables } from './tables.js';
import { clearDraft } from './drafts.js';
import { storedLanguage, storeLanguage, translator } from './i18n.js';
import { LanguagePicker, LoginPage } from './pages/SignIn.jsx';
import { WelcomePage } from './pages/Welcome.jsx';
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
import { DetailsPopup } from './pages/Profile.jsx';
import { MfaRequiredPage } from './pages/TwoStep.jsx';
import { EmployeesPage } from './admin/EmployeesPage.jsx';
import { DepartmentsPage } from './admin/DepartmentsPage.jsx';
import { CategoriesPage } from './admin/CategoriesPage.jsx';
import { ImportPage } from './admin/ImportPage.jsx';
import { ExceptionsPage } from './admin/ExceptionsPage.jsx';
import { VoicePage } from './admin/VoicePage.jsx';
import { RoutingPage } from './admin/RoutingPage.jsx';
import { Icon } from './icons.jsx';
import '@fontsource-variable/inter';
import './style.css';

const TOKEN_KEY = 'ticket_token';
const CONTACT_LATER_KEY = 'vts.contactLater';
const THEME_KEY = 'vts-theme';
const ALERT_POLL_MS = 60 * 1000;

// Admin pages, grouped in the side menu.
const ADMIN_GROUPS = [
  {
    label: 'People',
    pages: [
      { id: 'employees', label: 'Employees', icon: 'users', Page: EmployeesPage },
      { id: 'import', label: 'HR import', icon: 'upload', Page: ImportPage },
    ],
  },
  {
    label: 'Organisation',
    pages: [
      { id: 'departments', label: 'Departments & staff', icon: 'building', Page: DepartmentsPage },
      { id: 'categories', label: 'Categories', icon: 'tag', Page: CategoriesPage },
      { id: 'sla', label: 'SLA', icon: 'clock', Page: SlaPage },
    ],
  },
  {
    label: 'Routing and channels',
    pages: [
      { id: 'routing', label: 'Routing', icon: 'route', Page: RoutingPage },
      { id: 'voice', label: 'Voice', icon: 'wave', Page: VoicePage },
      { id: 'notifications', label: 'Notifications', icon: 'message', Page: NotificationsPage },
    ],
  },
  {
    label: 'Oversight',
    pages: [
      { id: 'exceptions', label: 'Exceptions', icon: 'alert', Page: ExceptionsPage },
      { id: 'audit', label: 'Audit', icon: 'file', Page: AuditPage },
      { id: 'settings', label: 'Settings', icon: 'settings', Page: SettingsPage },
    ],
  },
];
const ADMIN_PAGES = ADMIN_GROUPS.flatMap((group) => group.pages);

const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');

function NavLink({ item, current, t }) {
  return (
    <a
      href={`#/${item.id}`}
      aria-current={current === item.id ? 'page' : undefined}
      aria-label={item.count ? `${item.label}, ${t('alertsUnread', { n: item.count })}` : undefined}
    >
      <Icon name={item.icon} />
      <span className="nav-label">{item.label}</span>
      {item.count > 0 && (
        <span className="count" aria-hidden="true">
          {item.count > 99 ? '99+' : item.count}
        </span>
      )}
    </a>
  );
}

// Light for everyone, whatever the device's own setting; dark only when the person chose it here.
const THEME_COLORS = { light: '#f5f6fb', dark: '#0a0d1a' }; // --bg-main, for the browser's own bar
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = (name) => document.querySelector(`meta[name="${name}"]`);
  // "only light" also stops a phone's browser from darkening the page by itself.
  meta('color-scheme')?.setAttribute('content', theme === 'dark' ? 'dark' : 'only light');
  meta('theme-color')?.setAttribute('content', THEME_COLORS[theme]);
}
applyTheme(localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light');

function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme);
  const toggle = useCallback(() => {
    setTheme((current) => {
      const next = current === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem(THEME_KEY, next);
      return next;
    });
  }, []);
  return [theme, toggle];
}

function ThemeToggle({ t, theme, onToggle, withText }) {
  const dark = theme === 'dark';
  if (withText)
    return (
      <button type="button" className="secondary" onClick={onToggle}>
        <Icon name={dark ? 'sun' : 'moon'} size={18} />
        <span>{dark ? t('themeLight') : t('themeDark')}</span>
      </button>
    );
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      onClick={onToggle}
      aria-label={dark ? t('themeLight') : t('themeDark')}
      title={dark ? t('themeLight') : t('themeDark')}
    >
      <Icon name={dark ? 'sun' : 'moon'} size={19} />
    </button>
  );
}

function greeting(t) {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: 'numeric', timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    ),
  );
  if (hour < 12) return t('goodMorning');
  return hour < 17 ? t('goodAfternoon') : t('goodEvening');
}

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
  const [menuOpen, setMenuOpen] = useState(false);
  const [contactLater, setContactLater] = useState(() =>
    Boolean(sessionStorage.getItem(CONTACT_LATER_KEY)),
  );
  const [t, setLanguage] = useLanguage();
  const [theme, toggleTheme] = useTheme();

  const endSession = useCallback((notice = '') => {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(CONTACT_LATER_KEY);
    setContactLater(false);
    setToken('');
    setUser(null);
    setSignInNotice(notice);
  }, []);
  // The server ended the session (expiry, password change elsewhere, deactivation). The unsent
  // draft is kept so the employee can finish it after signing in again.
  const onUnauthorized = useCallback(() => endSession(t('sessionExpired')), [endSession, t]);
  const api = useMemo(() => createApi(token, onUnauthorized), [token, onUnauthorized]);

  const skipDetails = () => {
    sessionStorage.setItem(CONTACT_LATER_KEY, '1');
    setContactLater(true);
  };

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
      setMenuOpen(false);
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

  // The open menu closes with Escape, like any other pop-up.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event) => event.key === 'Escape' && setMenuOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  // The unread count: on each page change, when alerts are read, and every minute.
  useEffect(() => {
    if (!token || !user || user.mfa?.setupNeeded || user.passwordChangeRequired) return undefined;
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
    return (
      <LoginPage t={t} onLanguage={setLanguage} onSignedIn={startSession} notice={signInNotice} />
    );
  if (!user)
    return (
      <p className="shell loading" role="status">
        …
      </p>
    );
  // Signed in with the default password: checking their details and choosing their own comes before
  // anything else (the server
  // refuses other calls). Admins then set up two-step sign-in.
  if (user.passwordChangeRequired)
    return (
      <WelcomePage
        api={api}
        user={user}
        t={t}
        onLanguage={setLanguage}
        onSession={(newToken, newUser) => {
          skipDetails(); // they have just been asked
          startSession(newToken, newUser);
        }}
        onSignOut={signOut}
      />
    );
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
  // The departments' staff see their departments' tickets; anyone keeps the queue while they
  // still hold a ticket they picked up.
  const hasQueue = isAdmin || user.departmentStaff || user.assignedOpen > 0;
  const hasReports = isAdmin || user.departmentStaff;
  const nav = [
    { id: 'new', label: t('navNew'), icon: 'plus', quick: true },
    { id: 'mine', label: t('navMine'), icon: 'list', quick: true },
    ...(hasQueue ? [{ id: 'queue', label: t('navQueue'), icon: 'inbox', quick: true }] : []),
    // The server decides which departments' figures they see.
    ...(hasReports ? [{ id: 'reports', label: t('navReports'), icon: 'chart' }] : []),
    { id: 'alerts', label: t('navAlerts'), icon: 'bell', count: unread, quick: true },
    { id: 'account', label: t('navAccount'), icon: 'user' },
  ];
  const adminPage = isAdmin && ADMIN_PAGES.find((page) => page.id === route.page);
  const props = { api, user, t, notify: setMessage };

  let content;
  if (adminPage) content = <adminPage.Page {...props} />;
  else if (route.page === 'mine') content = <MyTicketsPage {...props} />;
  else if (route.page === 'queue') content = <QueuePage {...props} />;
  else if (route.page === 'reports' && hasReports) content = <ReportsPage {...props} />;
  else if (route.page === 'alerts')
    content = <AlertsPage {...props} onAlertsRead={() => setAlertsVersion((v) => v + 1)} />;
  else if (route.page === 'ticket' && route.param)
    content = <TicketDetailPage {...props} id={route.param} />;
  else if (route.page === 'account') content = <AccountPage {...props} onSession={startSession} />;
  else content = <NewTicketPage {...props} />;
  const current = adminPage
    ? adminPage.id
    : (nav.find((item) => item.id === route.page)?.id ?? (route.page === 'ticket' ? '' : 'new'));

  const quick = nav.filter((item) => item.quick && item.id !== 'new');
  const newItem = nav.find((item) => item.id === 'new');
  const firstName = user.name.split(/\s+/)[0];

  return (
    <div className={menuOpen ? 'app menu-open' : 'app'}>
      <aside id="sidenav" className="sidenav">
        <a className="brand side-brand" href="#/new">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="shield" size={20} />
          </span>
          <span className="brand-text">
            <span className="brand-name">{t('appName')}</span>
            <span className="brand-tag">{t('tagline')}</span>
          </span>
        </a>
        <a className="side-cta" href="#/new">
          <Icon name="plus" size={18} />
          {t('navNew')}
        </a>
        <nav className="nav-section" aria-label="Main">
          {nav
            .filter((item) => item.id !== 'new')
            .map((item) => (
              <NavLink key={item.id} item={item} current={current} t={t} />
            ))}
        </nav>
        {isAdmin && (
          <nav className="nav-section admin-nav" aria-label="Administration">
            {ADMIN_GROUPS.map((group) => (
              <div key={group.label} className="nav-group">
                <p className="nav-heading">{group.label}</p>
                {group.pages.map((page) => (
                  <NavLink key={page.id} item={page} current={current} t={t} />
                ))}
              </div>
            ))}
          </nav>
        )}
        <div className="drawer-footer">
          <LanguagePicker t={t} onChange={setLanguage} />
          <ThemeToggle t={t} theme={theme} onToggle={toggleTheme} withText />
          <button type="button" className="secondary" onClick={signOut}>
            <Icon name="logout" size={18} />
            <span>{t('signOut')}</span>
          </button>
        </div>
      </aside>
      {menuOpen && (
        <button
          type="button"
          className="scrim"
          aria-label={t('closeMenu')}
          onClick={() => setMenuOpen(false)}
        />
      )}

      <div className="main-col">
        <header className="topbar">
          <a className="brand top-brand" href="#/new">
            <span className="brand-mark" aria-hidden="true">
              <Icon name="shield" size={18} />
            </span>
            <span className="brand-name">{t('appName')}</span>
          </a>
          <p className="greeting">
            {greeting(t)}, <strong>{firstName}</strong>
          </p>
          <div className="topbar-right">
            <LanguagePicker t={t} onChange={setLanguage} />
            <ThemeToggle t={t} theme={theme} onToggle={toggleTheme} />
            <a className="user-chip" href="#/account" title={t('navAccount')}>
              <span className="avatar" aria-hidden="true">
                {initials(user.name)}
              </span>
              <p className="who">
                <span className="who-name">{user.name}</span>
                <span className="who-sep"> · </span>
                <span className="who-id">{user.employeeId}</span>
              </p>
            </a>
            <button type="button" className="ghost sign-out" onClick={signOut}>
              <Icon name="logout" size={18} />
              <span>{t('signOut')}</span>
            </button>
          </div>
        </header>

        <main key={route.key} className="content">
          {message && (
            <div className="notice toast">
              <span role="status">{message}</span>
              <button
                type="button"
                className="ghost"
                aria-label={t('closeMessage')}
                onClick={() => setMessage('')}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
          )}
          {content}
        </main>
      </div>

      <nav className="bottombar" aria-label={t('quickNav')}>
        {quick.slice(0, Math.ceil(quick.length / 2)).map((item) => (
          <NavLink key={item.id} item={item} current={current} t={t} />
        ))}
        <a
          className="fab"
          href="#/new"
          aria-current={current === 'new' ? 'page' : undefined}
          aria-label={newItem.label}
        >
          <Icon name="plus" size={26} />
        </a>
        {quick.slice(Math.ceil(quick.length / 2)).map((item) => (
          <NavLink key={item.id} item={item} current={current} t={t} />
        ))}
        <button
          type="button"
          className={menuOpen ? 'more active' : 'more'}
          aria-expanded={menuOpen}
          aria-controls="sidenav"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Icon name="menu" />
          <span className="nav-label">{t('menu')}</span>
        </button>
      </nav>

      {/* Their details, asked for once per sign-in; "Later" goes straight on, so nobody with an
          urgent problem is held up. */}
      {user.contactNeeded && !contactLater && (
        <DetailsPopup api={api} user={user} t={t} onDone={skipDetails} />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
watchTables();
