// Reports for department staff (their departments) and admins (all departments; restricted
// categories only where they work in the department). Every figure, the ticket list and the export
// use the same filters, so the numbers add up to the tickets listed.
//
// Layout: a period picker and the main filters at the top (they apply at once), four headline
// figures, then tabs for the overview charts, the departments and the ticket list. The chosen
// period, filters and tab are kept for the browser tab, so opening a ticket and coming back keeps
// the view.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../icons.jsx';
import { PRIORITY_LABELS } from '../routing.jsx';
import { StatusBadge, errorText } from './common.jsx';
import { StarsView } from './Ratings.jsx';

const TIME_ZONE = 'Asia/Kolkata';
const DAY = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;

const STATUS_OPTIONS = [
  ['', 'Any status'],
  ['OPEN', 'Still open'],
  ['TRIAGE', 'Under review (no department yet)'],
  ['ASSIGNED', 'Assigned, not picked up'],
  ['IN_PROGRESS', 'In progress'],
  ['INFO_REQUESTED', 'Waiting for employee'],
  ['RESOLVED', 'Resolved, awaiting confirmation'],
  ['CLOSED', 'Closed'],
  ['CANCELLED', 'Cancelled'],
];
const SLA_OPTIONS = [
  ['', 'Any'],
  ['MET', 'Resolved within targets'],
  ['MISSED', 'Missed a target'],
  ['RESPONSE_MISSED', 'Missed the response target'],
  ['RESOLUTION_MISSED', 'Missed the resolution target'],
  ['OVERDUE', 'Overdue now'],
];
const SOURCE_OPTIONS = [
  ['', 'Voice or typed'],
  ['VOICE', 'Voice'],
  ['TEXT', 'Typed'],
];
const PRIORITY_OPTIONS = [['', 'Any priority'], ...Object.entries(PRIORITY_LABELS)];
// Status order for the breakdown: from waiting to finished.
const STATUS_ORDER = [
  'TRIAGE',
  'ASSIGNED',
  'IN_PROGRESS',
  'INFO_REQUESTED',
  'RESOLVED',
  'CLOSED',
  'CANCELLED',
];

const EMPTY_FILTERS = {
  department: '',
  category: '',
  priority: '',
  status: '',
  sla: '',
  source: '',
  location: '',
  number: '',
};
const MORE_FILTERS = ['category', 'priority', 'sla', 'source', 'location'];

// ---------- Dates (India time, as the server counts them) ----------

const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
const addDays = (date, n) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
const asDate = (day) => new Date(`${day}T00:00:00+05:30`);
const shortDay = (day) =>
  asDate(day).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: TIME_ZONE });
const longDay = (day) =>
  asDate(day).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: TIME_ZONE,
  });

const PERIODS = [
  { id: '7d', label: '7 days', range: (today) => [addDays(today, -6), today] },
  { id: '30d', label: '30 days', range: (today) => [addDays(today, -29), today] },
  { id: '90d', label: '90 days', range: (today) => [addDays(today, -89), today] },
  { id: 'month', label: 'This month', range: (today) => [`${today.slice(0, 8)}01`, today] },
  {
    id: 'lastMonth',
    label: 'Last month',
    range: (today) => {
      const end = addDays(`${today.slice(0, 8)}01`, -1);
      return [`${end.slice(0, 8)}01`, end];
    },
  },
  { id: '12m', label: '12 months', range: (today) => [addDays(today, -364), today] },
];

// ---------- Formatting ----------

const hours = (value) => {
  if (value == null) return '—';
  if (value < 1) return `${Math.max(1, Math.round(value * 60))} min`;
  return value < 24 ? `${value.toFixed(1)} h` : `${(value / 24).toFixed(1)} days`;
};
const percent = (value) => (value == null ? '—' : `${value}%`);
const share = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
const number = (value) => (value ?? 0).toLocaleString('en-IN');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

// ---------- Saved view ----------

const DEFAULT_VIEW = {
  period: '30d',
  from: '',
  to: '',
  tab: 'overview',
  filters: EMPTY_FILTERS,
  showMore: false,
};

function loadView(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (!saved || typeof saved !== 'object') return DEFAULT_VIEW;
    return { ...DEFAULT_VIEW, ...saved, filters: { ...EMPTY_FILTERS, ...saved.filters } };
  } catch {
    return DEFAULT_VIEW;
  }
}

function rangeOf(view, today) {
  if (view.period === 'custom' && view.from && view.to) return [view.from, view.to];
  return (PERIODS.find((p) => p.id === view.period) ?? PERIODS[1]).range(today);
}

/** A text box that applies its value after the typing stops (or on Enter). */
function useDebouncedText(value, apply, delay = 450) {
  const [text, setText] = useState(value);
  const [applied, setApplied] = useState(value);
  const applyRef = useRef(apply);
  useEffect(() => {
    applyRef.current = apply;
  });
  // A change from outside (a removed chip, "Clear all") replaces what is typed.
  if (value !== applied) {
    setApplied(value);
    if (value !== text.trim()) setText(value);
  }
  useEffect(() => {
    if (text.trim() === value) return undefined;
    const timer = setTimeout(() => applyRef.current(text.trim()), delay);
    return () => clearTimeout(timer);
  }, [text, value, delay]);
  return [text, setText, () => applyRef.current(text.trim())];
}

// ---------- Small pieces ----------

function Kpi({ icon, tone, label, value, detail, meter, note }) {
  return (
    <div className={`rp-kpi tone-${tone}`}>
      <div className="rp-kpi-top">
        <span className="rp-kpi-icon">
          <Icon name={icon} size={18} />
        </span>
        <span className="rp-kpi-label">{label}</span>
        {note && <span className="rp-kpi-note">{note}</span>}
      </div>
      <strong className="rp-kpi-value">{value}</strong>
      {meter != null && (
        <span className="rp-meter" aria-hidden="true">
          <span style={{ width: `${Math.max(0, Math.min(100, meter))}%` }} />
        </span>
      )}
      {detail && <span className="rp-kpi-detail">{detail}</span>}
    </div>
  );
}

function Stat({ label, value, detail }) {
  return (
    <div className="rp-stat">
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {detail && <small>{detail}</small>}
      </dd>
    </div>
  );
}

function Card({ title, subtitle, action, children, className = '' }) {
  return (
    <section className={`rp-card ${className}`}>
      <header className="rp-card-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

/** Horizontal bars with the value and its share at each bar's tip; rows may be buttons. */
function Bars({ rows, total, stacked = false, empty = 'Nothing to show for this period.' }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length || rows.every((r) => !r.n)) return <p className="rp-empty-line">{empty}</p>;
  return (
    <ul className={stacked ? 'rp-bars stacked' : 'rp-bars'}>
      {rows.map((row) => {
        const body = (
          <>
            <span className="rp-bar-label">{row.label}</span>
            <span className="rp-bar-track">
              <span
                className={`rp-bar tone-${row.tone ?? 'primary'}${row.n ? '' : ' zero'}`}
                style={{ width: `${(row.n / max) * 100}%` }}
              />
            </span>
            <span className="rp-bar-value">
              {number(row.n)}
              {total ? <small>{share(row.n, total)}%</small> : null}
            </span>
          </>
        );
        return (
          <li key={row.key ?? row.label}>
            {row.onClick ? (
              <button type="button" className="rp-bar-row" onClick={row.onClick} title={row.title}>
                {body}
              </button>
            ) : (
              <div className="rp-bar-row">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A round axis maximum: 1, 2, 5 × 10^n. */
function niceMax(value) {
  if (value <= 4) return 4;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((m) => m * power).find((m) => m >= value);
}

const SERIES = [
  { key: 'opened', label: 'Opened', className: 'series-opened' },
  { key: 'closed', label: 'Closed', className: 'series-closed' },
];

/** Opened and closed per day: two lines on one axis, a crosshair and a table view. */
function DailyChart({ days }) {
  const [active, setActive] = useState(null);
  // Drawn at the container's real width, so text and lines keep their size on a phone.
  const areaRef = useRef(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setW(Math.max(280, Math.round(entry.contentRect.width))),
    );
    observer.observe(areaRef.current);
    return () => observer.disconnect();
  }, []);
  const H = 250;
  const M = { top: 16, right: 16, bottom: 30, left: 40 };
  const max = niceMax(Math.max(1, ...days.flatMap((d) => [d.opened, d.closed])));
  const x = (i) =>
    M.left +
    (days.length === 1
      ? (W - M.left - M.right) / 2
      : (i * (W - M.left - M.right)) / (days.length - 1));
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const ticks = [0, max / 4, max / 2, (max * 3) / 4, max].filter((v) => Number.isInteger(v));
  const labelCount = Math.max(2, Math.min(6, Math.floor(W / 120)));
  const xLabels = [
    ...new Set(
      Array.from({ length: labelCount }, (_, k) =>
        Math.round((k * (days.length - 1)) / (labelCount - 1)),
      ),
    ),
  ];
  const linePoints = (key) => days.map((d, i) => `${x(i)},${y(d[key])}`).join(' ');
  const area = `M${x(0)},${y(0)} L${linePoints('opened').replaceAll(' ', ' L')} L${x(days.length - 1)},${y(0)} Z`;

  const pick = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    const step = days.length > 1 ? (W - M.left - M.right) / (days.length - 1) : 1;
    setActive(Math.max(0, Math.min(days.length - 1, Math.round((px - M.left) / step))));
  };
  const onKey = (event) => {
    if (event.key === 'ArrowLeft') setActive((i) => Math.max(0, (i ?? days.length) - 1));
    else if (event.key === 'ArrowRight') setActive((i) => Math.min(days.length - 1, (i ?? -1) + 1));
    else if (event.key === 'Escape') setActive(null);
    else return;
    event.preventDefault();
  };
  const point = active == null ? null : days[active];

  return (
    <figure className="chart rp-chart">
      {/* The card's heading carries the legend with the totals. */}
      <figcaption>
        <span className="hint">Point at the chart, or use the arrow keys, for each day.</span>
      </figcaption>
      <div className="chart-area" ref={areaRef}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Line chart of tickets opened and closed per day. Use the arrow keys for each day's values, or open the table below."
          tabIndex={0}
          onPointerMove={pick}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((i) => i ?? days.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line className="grid" x1={M.left} x2={W - M.right} y1={y(tick)} y2={y(tick)} />
              <text className="axis" x={M.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">
                {tick.toLocaleString('en-IN')}
              </text>
            </g>
          ))}
          {xLabels.map((i) => (
            <text
              key={i}
              className="axis"
              x={x(i)}
              y={H - 8}
              textAnchor={
                i === 0 && days.length > 1
                  ? 'start'
                  : i === days.length - 1 && days.length > 1
                    ? 'end'
                    : 'middle'
              }
            >
              {shortDay(days[i].day)}
            </text>
          ))}
          {days.length > 1 && <path className="area-opened" d={area} />}
          {point && (
            <line
              className="crosshair"
              x1={x(active)}
              x2={x(active)}
              y1={M.top}
              y2={H - M.bottom}
            />
          )}
          {SERIES.map((s) => (
            <polyline key={s.key} className={s.className} points={linePoints(s.key)} />
          ))}
          {point &&
            SERIES.map((s) => (
              <circle
                key={s.key}
                className={`dot ${s.className}`}
                cx={x(active)}
                cy={y(point[s.key])}
                r="5"
              />
            ))}
        </svg>
        {point && (
          <div
            className="chart-tooltip"
            role="status"
            style={{
              left: `${(x(active) / W) * 100}%`,
              transform: `translateX(${active > days.length / 2 ? 'calc(-100% - 12px)' : '12px'})`,
            }}
          >
            <span>{longDay(point.day)}</span>
            {SERIES.map((s) => (
              <span key={s.key} className="tooltip-row">
                <svg width="14" height="8" aria-hidden="true">
                  <line x1="1" y1="4" x2="13" y2="4" className={s.className} />
                </svg>
                <strong>{point[s.key]}</strong> {s.label.toLowerCase()}
              </span>
            ))}
          </div>
        )}
      </div>
      <details>
        <summary>Show as a table</summary>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Opened</th>
                <th>Closed</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day}>
                  <td>{longDay(d.day)}</td>
                  <td>{d.opened}</td>
                  <td>{d.closed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

// ---------- Period and filters ----------

function PeriodPicker({ view, range, update }) {
  const custom = view.period === 'custom';
  // Keeps the dates in order and within the longest period the server accepts.
  const setDate = (field, value) => {
    if (!value) return;
    let [from, to] = range;
    if (field === 'from') {
      from = value;
      if (to < from) to = from;
      if (daysBetween(from, to) > MAX_RANGE_DAYS) to = addDays(from, MAX_RANGE_DAYS - 1);
    } else {
      to = value;
      if (from > to) from = to;
      if (daysBetween(from, to) > MAX_RANGE_DAYS) from = addDays(to, -(MAX_RANGE_DAYS - 1));
    }
    update({ period: 'custom', from, to });
  };
  return (
    <div className="rp-period">
      <div className="segmented" role="group" aria-label="Period">
        {PERIODS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={view.period === p.id}
            onClick={() => update({ period: p.id })}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={custom}
          onClick={() => update({ period: 'custom', from: range[0], to: range[1] })}
        >
          <Icon name="calendar" size={16} />
          Custom
        </button>
      </div>
      {custom && (
        <div className="rp-dates">
          <label>
            From
            <input
              type="date"
              value={range[0]}
              max={istToday()}
              onChange={(e) => setDate('from', e.target.value)}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={range[1]}
              max={istToday()}
              onChange={(e) => setDate('to', e.target.value)}
            />
          </label>
        </div>
      )}
    </div>
  );
}

function Select({ label, value, choices, onChange }) {
  return (
    <label className="rp-field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {choices.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function LocationField({ value, onApply }) {
  const [text, setText, applyNow] = useDebouncedText(value, onApply);
  return (
    <label className="rp-field">
      <span>Location contains</span>
      <input
        value={text}
        maxLength={100}
        placeholder="e.g. ICU, Block B"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && applyNow()}
      />
    </label>
  );
}

function Filters({ options, view, setFilter, update }) {
  const { filters } = view;
  const departmentChoices = [
    ['', 'All departments'],
    ...options.departments.map((d) => [d._id, d.active ? d.name : `${d.name} (inactive)`]),
  ];
  const categories = options.categories.filter(
    (c) => !filters.department || String(c.department) === filters.department,
  );
  const moreCount = MORE_FILTERS.filter((f) => filters[f]).length;
  const showDepartment = options.departments.length > 1;

  return (
    <>
      <div className="rp-filter-row">
        {showDepartment && (
          <Select
            label="Department"
            value={filters.department}
            choices={departmentChoices}
            onChange={(v) => setFilter({ department: v, category: '' })}
          />
        )}
        <Select
          label="Status"
          value={filters.status}
          choices={STATUS_OPTIONS}
          onChange={(v) => setFilter({ status: v })}
        />
        <button
          type="button"
          className="secondary rp-more"
          aria-expanded={view.showMore}
          aria-controls="rp-more-filters"
          onClick={() => update({ showMore: !view.showMore })}
        >
          <Icon name="filter" size={16} />
          {view.showMore ? 'Fewer filters' : 'More filters'}
          {moreCount > 0 && <span className="rp-count">{moreCount}</span>}
        </button>
      </div>
      {view.showMore && (
        <div className="rp-filter-grid" id="rp-more-filters">
          <Select
            label="Category"
            value={filters.category}
            choices={[['', 'All categories'], ...categories.map((c) => [c._id, c.name])]}
            onChange={(v) => setFilter({ category: v })}
          />
          <Select
            label="Priority"
            value={filters.priority}
            choices={PRIORITY_OPTIONS}
            onChange={(v) => setFilter({ priority: v })}
          />
          <Select
            label="Service targets (SLA)"
            value={filters.sla}
            choices={SLA_OPTIONS}
            onChange={(v) => setFilter({ sla: v })}
          />
          <Select
            label="Reported by"
            value={filters.source}
            choices={SOURCE_OPTIONS}
            onChange={(v) => setFilter({ source: v })}
          />
          <LocationField value={filters.location} onApply={(v) => setFilter({ location: v })} />
        </div>
      )}
    </>
  );
}

/** The filters in force as removable chips. */
function ActiveFilters({ options, filters, setFilter, clearAll }) {
  const label = (choices, value) => choices.find(([v]) => v === value)?.[1] ?? value;
  const chips = [
    filters.department && {
      key: 'department',
      text: options.departments.find((d) => d._id === filters.department)?.name ?? 'Department',
      clear: { department: '', category: '' },
    },
    filters.category && {
      key: 'category',
      text: options.categories.find((c) => c._id === filters.category)?.name ?? 'Category',
    },
    filters.status && { key: 'status', text: label(STATUS_OPTIONS, filters.status) },
    filters.priority && {
      key: 'priority',
      text: `${label(PRIORITY_OPTIONS, filters.priority)} priority`,
    },
    filters.sla && { key: 'sla', text: label(SLA_OPTIONS, filters.sla) },
    filters.source && { key: 'source', text: label(SOURCE_OPTIONS, filters.source) },
    filters.location && { key: 'location', text: `Location: “${filters.location}”` },
    filters.number && { key: 'number', text: `Ticket: “${filters.number}”` },
  ].filter(Boolean);
  if (!chips.length) return null;
  return (
    <div className="rp-chips" aria-label="Filters in use">
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          className="rp-chip"
          onClick={() => setFilter(chip.clear ?? { [chip.key]: '' })}
          aria-label={`Remove filter: ${chip.text}`}
        >
          {chip.text}
          <Icon name="close" size={14} />
        </button>
      ))}
      <button type="button" className="link" onClick={clearAll}>
        Clear all
      </button>
    </div>
  );
}

// ---------- Tabs ----------

function OverviewTab({ report, options, setFilter, t }) {
  const { totals, backlog, days } = report;
  const busiest = days.reduce((best, d) => (d.opened > (best?.opened ?? 0) ? d : best), null);
  const statusRows = STATUS_ORDER.filter((s) => report.byStatus[s]).map((s) => ({
    key: s,
    label: <StatusBadge t={t} status={s} staff />,
    n: report.byStatus[s],
    tone: STATUS_TONE[s],
  }));
  const knownCategories = new Set(options.categories.map((c) => String(c._id)));
  const ageTones = ['primary', 'primary', 'warning', 'danger', 'danger'];

  return (
    <div className="rp-overview">
      <Card
        className="rp-span-2"
        title="Tickets over time"
        subtitle={
          busiest
            ? `Busiest day: ${longDay(busiest.day)}, with ${plural(busiest.opened, 'ticket')} opened.`
            : 'No tickets were opened in this period.'
        }
        action={
          <div className="rp-mini-totals">
            <span>
              <b className="dot-opened" aria-hidden="true" />
              {number(totals.opened)} opened
            </span>
            <span>
              <b className="dot-closed" aria-hidden="true" />
              {number(totals.closed)} closed
            </span>
          </div>
        }
      >
        <DailyChart days={days} />
      </Card>

      <Card
        title="How long open tickets have waited"
        subtitle={`All ${plural(backlog.open, 'open ticket')}, whatever the period${
          backlog.medianAgeDays != null ? ` · typical wait ${backlog.medianAgeDays} days` : ''
        }.`}
      >
        <Bars
          rows={backlog.ages.map((b, i) => ({ label: b.label, n: b.n, tone: ageTones[i] }))}
          total={backlog.open}
          stacked
          empty="No tickets are open. Everything is dealt with."
        />
      </Card>

      <Card
        className="rp-span-2"
        title="Most common problems"
        subtitle="Top categories of the tickets opened. Select one to see only its tickets."
      >
        <Bars
          total={totals.opened}
          rows={report.topCategories.map((row) => {
            const id = row.category?._id && String(row.category._id);
            return {
              key: id ?? 'none',
              label: row.category?.name ?? 'Not categorised (under review)',
              n: row.n,
              onClick:
                id && knownCategories.has(id) ? () => setFilter({ category: id }) : undefined,
              title: id ? `Show only ${row.category.name}` : undefined,
            };
          })}
        />
      </Card>

      <Card
        title="Where they are now"
        subtitle="Status today of the tickets opened in this period."
      >
        <Bars rows={statusRows} total={totals.opened} stacked />
        <div className="rp-priorities" aria-label="By priority">
          {['URGENT', 'HIGH', 'NORMAL'].map((p) => (
            <div
              key={p}
              className={`rp-priority p-${p.toLowerCase()}${report.byPriority[p] ? '' : ' none'}`}
            >
              <span>{PRIORITY_LABELS[p]}</span>
              <strong>{number(report.byPriority[p] ?? 0)}</strong>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

const STATUS_TONE = {
  TRIAGE: 'warning',
  ASSIGNED: 'primary',
  IN_PROGRESS: 'teal',
  INFO_REQUESTED: 'warning',
  RESOLVED: 'success',
  CLOSED: 'neutral',
  CANCELLED: 'neutral',
};

function DepartmentsTab({ report, openDepartment }) {
  const rows = report.byDepartment;
  const max = Math.max(1, ...rows.map((r) => r.opened));
  if (!rows.length) return <EmptyState text="No tickets were opened in this period." />;
  return (
    <section className="rp-card">
      <header className="rp-card-head">
        <div>
          <h3>Departments</h3>
          <p>
            Tickets opened in the period, by the department they are with now. Select one to see its
            tickets.
          </p>
        </div>
      </header>
      <div className="table-wrap rp-table">
        <table>
          <thead>
            <tr>
              <th>Department</th>
              <th>Opened</th>
              <th>Still open</th>
              <th>Missed a target</th>
              <th>Typical time to resolve</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const id = row.department?._id;
              const missedShare = share(row.missed, row.opened);
              return (
                <tr key={id ?? 'triage'}>
                  <td className="rp-strong">
                    {row.department?.name ?? 'Not yet routed (under review)'}
                  </td>
                  <td>
                    <span className="rp-inline-bar">
                      <span style={{ width: `${(row.opened / max) * 100}%` }} />
                    </span>
                    {number(row.opened)}
                  </td>
                  <td>{number(row.open)}</td>
                  <td>
                    {row.missed ? (
                      <span className={`rp-pill ${missedShare >= 25 ? 'bad' : 'warn'}`}>
                        {number(row.missed)} · {missedShare}%
                      </span>
                    ) : (
                      <span className="rp-pill good">None</span>
                    )}
                  </td>
                  <td>{hours(row.resolutionHours)}</td>
                  <td>
                    {id && (
                      <button
                        type="button"
                        className="ghost rp-row-action"
                        onClick={() => openDepartment(String(id))}
                      >
                        View tickets
                        <Icon name="chevron" size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Admin: the stars given in the period, and the staff who resolved those tickets, best first. */
function StaffRatingsTab({ ratings }) {
  if (!ratings.count)
    return (
      <EmptyState text="No ratings were given in this period. Employees rate a ticket when they close it." />
    );
  const staff = ratings.staff ?? [];
  let rank = 0;
  return (
    <div className="rp-overview rp-ratings">
      <Card
        title="Ratings given"
        subtitle={`${plural(ratings.count, 'rating')} from employees closing tickets in this period.`}
      >
        <div className="rp-rating-score">
          <strong>{ratings.average.toFixed(1)}</strong>
          <StarsView value={ratings.average} label={`${ratings.average} out of 5`} />
        </div>
        <Bars
          total={ratings.count}
          stacked
          rows={[5, 4, 3, 2, 1].map((n) => ({
            key: n,
            label: `${n} ${n === 1 ? 'star' : 'stars'}`,
            n: ratings.stars[n - 1],
            tone: n >= 4 ? 'success' : n === 3 ? 'warning' : 'danger',
          }))}
        />
      </Card>
      <Card
        className="rp-span-2"
        title="Top-rated staff"
        subtitle={`Credited to whoever resolved the ticket. At least ${ratings.minToRank} ratings to be ranked.`}
      >
        <div className="table-wrap rp-table">
          <table>
            <thead>
              <tr>
                <th>Rank</th>
                <th>Staff member</th>
                <th>Average</th>
                <th>Ratings</th>
                <th>5 stars</th>
                <th>1–2 stars</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((row) => {
                if (row.ranked) rank += 1;
                const low = row.stars[0] + row.stars[1];
                return (
                  <tr
                    key={String(row.employee._id)}
                    className={row.ranked ? undefined : 'rp-unranked'}
                  >
                    <td>
                      {row.ranked ? (
                        <span className={`rp-rank${rank <= 3 ? ` top-${rank}` : ''}`}>{rank}</span>
                      ) : (
                        <span className="rp-rank none" title="Too few ratings to rank">
                          –
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="rp-person">
                        <strong>{row.employee.name}</strong>
                        <small>
                          {[
                            row.employee.employeeId,
                            row.employee.department,
                            !row.employee.active && 'inactive',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </span>
                    </td>
                    <td>
                      <span className="rp-rating-cell">
                        <strong>{row.average.toFixed(1)}</strong>
                        <StarsView
                          value={row.average}
                          size="sm"
                          label={`${row.average} out of 5`}
                        />
                      </span>
                    </td>
                    <td>{number(row.count)}</td>
                    <td>{share(row.stars[4], row.count)}%</td>
                    <td>
                      {low ? (
                        <span className="rp-pill warn">{number(low)}</span>
                      ) : (
                        <span className="rp-pill good">None</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {staff.some((row) => !row.ranked) && (
          <p className="rp-footnote">
            – : fewer than {ratings.minToRank} ratings in this period, so not ranked yet.
          </p>
        )}
      </Card>
    </div>
  );
}

function slaCell(row) {
  if (row.responseMissed && row.resolutionMissed)
    return <span className="rp-pill bad">Missed both</span>;
  if (row.resolutionMissed) return <span className="rp-pill bad">Late resolution</span>;
  if (row.responseMissed) return <span className="rp-pill warn">Late response</span>;
  if (row.resolutionDueAt) return <span className="rp-pill good">On target</span>;
  return <span className="rp-muted">No target</span>;
}

function TicketNumberSearch({ value, onApply }) {
  const [text, setText, applyNow] = useDebouncedText(value, onApply);
  return (
    <label className="rp-search">
      <Icon name="search" size={18} />
      <span className="sr-only">Find a ticket number</span>
      <input
        type="search"
        value={text}
        maxLength={40}
        placeholder="Find a ticket number"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && applyNow()}
      />
    </label>
  );
}

function TicketsTab({ api, t, notify, query, filters, setFilter, clearAll }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  // Loading until the rows on screen are those of the page asked for.
  const loading = data?.page !== page;
  useEffect(() => {
    let cancelled = false;
    api
      .get(`/reports/tickets?${query}&page=${page}`)
      .then((result) => !cancelled && setData(result))
      .catch((err) => !cancelled && notify(errorText(t, err)));
    return () => {
      cancelled = true;
    };
  }, [api, t, notify, query, page]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const first = data ? (page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.total, page * data.pageSize) : 0;

  return (
    <section className="rp-card">
      <header className="rp-card-head">
        <div>
          <h3>Tickets</h3>
          <p>
            {data
              ? data.total
                ? `Showing ${number(first)}–${number(last)} of ${plural(data.total, 'ticket')}, newest first.`
                : 'No tickets match.'
              : 'Loading…'}
          </p>
        </div>
        <TicketNumberSearch value={filters.number} onApply={(v) => setFilter({ number: v })} />
      </header>

      {data && data.total === 0 && (
        <EmptyState
          text="No tickets match this period and these filters."
          action={
            <button type="button" className="secondary" onClick={clearAll}>
              Clear filters
            </button>
          }
        />
      )}

      {data && data.rows.length > 0 && (
        <div className="table-wrap rp-table" aria-busy={loading}>
          <table>
            <thead>
              <tr>
                <th>Ticket</th>
                <th>Opened</th>
                <th>Department</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Picked up by</th>
                <th>Targets</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => {
                const opened = new Date(row.createdAt);
                return (
                  <tr key={row._id}>
                    <td>
                      <a className="rp-ticket ticket-number" href={`#/ticket/${row._id}`}>
                        {row.number}
                      </a>
                      <small className="rp-sub">{row.category ?? 'Not categorised'}</small>
                    </td>
                    <td className="rp-nowrap">
                      {opened.toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        timeZone: TIME_ZONE,
                      })}
                      <small className="rp-sub">
                        {opened.toLocaleTimeString('en-IN', {
                          hour: 'numeric',
                          minute: '2-digit',
                          timeZone: TIME_ZONE,
                        })}
                      </small>
                    </td>
                    <td>{row.department ?? <span className="rp-muted">Under review</span>}</td>
                    <td>
                      {row.priority === 'NORMAL' ? (
                        <span className="rp-muted">Normal</span>
                      ) : (
                        <span className={`badge priority-${String(row.priority).toLowerCase()}`}>
                          {PRIORITY_LABELS[row.priority] ?? row.priority}
                        </span>
                      )}
                    </td>
                    <td>
                      <StatusBadge t={t} status={row.status} staff />
                    </td>
                    <td>{row.assignee ?? <span className="rp-muted">Nobody yet</span>}</td>
                    <td>{slaCell(row)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <nav className="rp-pager" aria-label="Pages">
          <button
            type="button"
            className="secondary"
            disabled={page === 1 || loading}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </button>
          <span>
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={page === pages || loading}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

function EmptyState({ text, action }) {
  return (
    <div className="rp-empty">
      <span className="rp-empty-icon">
        <Icon name="search" size={22} />
      </span>
      <p>{text}</p>
      {action}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="rp" aria-busy="true">
      <p className="sr-only" role="status">
        Loading the report…
      </p>
      <div className="rp-skeleton head" />
      <div className="rp-skeleton toolbar" />
      <div className="rp-kpis">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="rp-skeleton kpi" />
        ))}
      </div>
      <div className="rp-skeleton chart" />
    </div>
  );
}

// ---------- Page ----------

export function ReportsPage({ api, user, t, notify }) {
  const storeKey = `reports.view:${user?.employeeId ?? ''}`;
  const [view, setView] = useState(() => loadView(storeKey));
  const [options, setOptions] = useState(null);
  const [report, setReport] = useState(null);
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [downloading, setDownloading] = useState('');

  const [from, to] = rangeOf(view, istToday());
  const range = [from, to];
  const { filters } = view;
  const query = useMemo(
    () =>
      new URLSearchParams(Object.entries({ from, to, ...filters }).filter(([, v]) => v)).toString(),
    [from, to, filters],
  );
  // Whether figures are on screen already: a later failure is a notice, a first one a page.
  const shownRef = useRef(false);
  useEffect(() => {
    shownRef.current = Boolean(report);
  });
  const busy = Boolean(report) && report.query !== query;

  useEffect(() => {
    sessionStorage.setItem(storeKey, JSON.stringify(view));
  }, [storeKey, view]);

  const update = (patch) => setView((current) => ({ ...current, ...patch }));
  const setFilter = (patch) =>
    setView((current) => ({ ...current, filters: { ...current.filters, ...patch } }));
  const clearAll = () => setView((current) => ({ ...current, filters: EMPTY_FILTERS }));

  useEffect(() => {
    api
      .get('/reports/options')
      .then(setOptions)
      .catch((err) => setFailed(errorText(t, err)));
  }, [api, t, attempt]);

  useEffect(() => {
    let cancelled = false;
    api
      .get(`/reports/summary?${query}`)
      .then((data) => {
        if (cancelled) return;
        setReport({ ...data, query });
        setFailed('');
        notify('');
      })
      .catch((err) => {
        if (cancelled) return;
        setReport((current) => current && { ...current, query });
        if (shownRef.current) notify(errorText(t, err));
        else setFailed(errorText(t, err));
      });
    return () => {
      cancelled = true;
    };
  }, [api, t, notify, query, attempt]);

  async function download(format) {
    setDownloading(format);
    try {
      await api.download(
        `/reports/export?${query}&format=${format}`,
        `tickets-${range[0]}-to-${range[1]}.${format}`,
      );
    } catch (err) {
      notify(errorText(t, err));
    } finally {
      setDownloading('');
    }
  }

  if (failed && (!options || !report))
    return (
      <section className="panel rp-failed">
        <h2>Reports</h2>
        <p className="error" role="alert">
          The report could not be loaded. {failed}
        </p>
        <button
          type="button"
          onClick={() => {
            setFailed('');
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </section>
    );
  if (!options || !report) return <Skeleton />;

  const { totals, backlog } = report;
  const sla = totals.sla;
  const within = sla.missedRate == null ? null : Math.round((100 - sla.missedRate) * 10) / 10;
  const slaTone =
    within == null ? 'neutral' : within >= 90 ? 'success' : within >= 75 ? 'warning' : 'danger';
  const tooMany = totals.opened > options.exportLimit;
  const exportTitle = tooMany
    ? `${number(totals.opened)} tickets match; a download holds at most ${number(options.exportLimit)}. Narrow the period or filters.`
    : totals.opened === 0
      ? 'No tickets to download'
      : `Download the ${plural(totals.opened, 'ticket')} listed`;
  const scopeText = options.admin
    ? 'All departments'
    : options.departments.map((d) => d.name).join(', ');
  const direct = totals.routing.employee + totals.routing.auto;
  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'departments', label: 'Departments', count: report.byDepartment.length },
    { id: 'tickets', label: 'Tickets', count: totals.opened },
    ...(options.admin
      ? [{ id: 'ratings', label: 'Staff ratings', count: report.ratings.staff?.length ?? 0 }]
      : []),
  ];
  const tab = tabs.some((x) => x.id === view.tab) ? view.tab : 'overview';

  return (
    <div className="rp">
      <header className="rp-head">
        <div>
          <h2>Reports</h2>
          <p>
            {scopeText} · {longDay(report.filters.from)} – {longDay(report.filters.to)}
            {busy && (
              <span className="rp-updating" role="status">
                Updating…
              </span>
            )}
          </p>
        </div>
        <div className="rp-export" role="group" aria-label="Download the ticket list">
          <button
            type="button"
            className="secondary"
            disabled={tooMany || !totals.opened || Boolean(downloading)}
            title={exportTitle}
            onClick={() => download('xlsx')}
          >
            <Icon name="download" size={18} />
            {downloading === 'xlsx' ? 'Preparing…' : 'Excel'}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={tooMany || !totals.opened || Boolean(downloading)}
            title={exportTitle}
            onClick={() => download('csv')}
          >
            <Icon name="download" size={18} />
            {downloading === 'csv' ? 'Preparing…' : 'CSV'}
          </button>
        </div>
      </header>

      <section className="rp-toolbar" aria-label="Period and filters">
        <PeriodPicker view={view} range={range} update={update} />
        <Filters options={options} view={view} setFilter={setFilter} update={update} />
        <ActiveFilters
          options={options}
          filters={view.filters}
          setFilter={setFilter}
          clearAll={clearAll}
        />
      </section>

      <div className="rp-body" aria-busy={busy}>
        <div className="rp-kpis">
          <Kpi
            icon="inbox"
            tone="primary"
            label="Tickets opened"
            value={number(totals.opened)}
            detail={`${number(totals.voice)} by voice · ${number(totals.opened - totals.voice)} typed`}
          />
          <Kpi
            icon="check"
            tone="success"
            label="Closed"
            value={number(totals.closed)}
            detail="Closed or cancelled in this period"
          />
          <Kpi
            icon="clock"
            tone={backlog.overdue ? 'danger' : 'warning'}
            label="Open now"
            note="all dates"
            value={number(backlog.open)}
            detail={
              <>
                <span className={backlog.overdue ? 'rp-bad' : undefined}>
                  {number(backlog.overdue)} overdue
                </span>{' '}
                · {number(backlog.triage)} waiting for a department
              </>
            }
          />
          <Kpi
            icon="shield"
            tone={slaTone}
            label="Within service targets"
            value={percent(within)}
            meter={within}
            detail={
              sla.withTargets
                ? `${number(sla.missed)} of ${plural(sla.withTargets, 'ticket')} missed a target`
                : 'No tickets with targets yet'
            }
          />
        </div>

        <dl className="rp-stats">
          <Stat
            label="First reply"
            value={hours(totals.firstResponseHours)}
            detail="typical time to first answer"
          />
          <Stat
            label="Time to resolve"
            value={hours(totals.resolutionHours)}
            detail="typical, from receiving it"
          />
          <Stat
            label="Reopened"
            value={percent(totals.reopen.rate)}
            detail={`${number(totals.reopen.reopened)} of ${number(totals.reopen.resolved)} resolved`}
          />
          <Stat
            label="Moved department"
            value={percent(totals.transfer.rate)}
            detail={`${plural(totals.transfer.transferred, 'accepted transfer')}`}
          />
          <Stat
            label="Employee rating"
            value={report.ratings.count ? `${report.ratings.average.toFixed(1)} ★` : '—'}
            detail={
              report.ratings.count
                ? `from ${plural(report.ratings.count, 'rating')}`
                : 'no ratings in this period'
            }
          />
          <Stat
            label="Re-routed by admin"
            value={percent(totals.routing.overrideRate)}
            detail={`${number(totals.routing.overridden)} of ${number(direct)} sent straight to a department`}
          />
        </dl>

        <div className="rp-tabs" role="tablist" aria-label="Report sections">
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              id={`rp-tab-${x.id}`}
              aria-selected={tab === x.id}
              aria-controls={`rp-panel-${x.id}`}
              onClick={() => update({ tab: x.id })}
            >
              {x.label}
              {x.count != null && <span className="rp-count">{number(x.count)}</span>}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`rp-panel-${tab}`} aria-labelledby={`rp-tab-${tab}`}>
          {tab === 'overview' && (
            <OverviewTab report={report} options={options} setFilter={setFilter} t={t} />
          )}
          {tab === 'departments' && (
            <DepartmentsTab
              report={report}
              openDepartment={(id) =>
                setView((current) => ({
                  ...current,
                  tab: 'tickets',
                  filters: { ...current.filters, department: id, category: '' },
                }))
              }
            />
          )}
          {tab === 'ratings' && <StaffRatingsTab ratings={report.ratings} />}
          {tab === 'tickets' && (
            <TicketsTab
              key={query}
              api={api}
              t={t}
              notify={notify}
              query={query}
              filters={view.filters}
              setFilter={setFilter}
              clearAll={clearAll}
            />
          )}
        </div>

        <details className="rp-help">
          <summary>
            <Icon name="info" size={16} />
            How these figures are counted
          </summary>
          <ul>
            <li>
              Every figure, the ticket list and the downloads cover the tickets opened in the chosen
              period that match the filters, so they always add up. “Open right now” and the waiting
              times are the exception: they show what is open today, whatever the period.
            </li>
            <li>
              First reply and time to resolve are medians (the typical ticket) in clock hours from
              the department receiving the ticket, not working hours. Time waiting for the employee
              does not count against a target.
            </li>
            <li>Reopened: tickets reopened out of those resolved at least once.</li>
            <li>Moved department: tickets another department accepted from the first one.</li>
            <li>
              Employee rating: the stars employees gave when they closed a ticket in the period
              (rating is optional), credited to the staff member who resolved it.
              {options.admin &&
                ` Staff ratings ranks those with at least ${report.ratings.minToRank} ratings.`}
            </li>
            <li>
              Re-routed by admin: tickets sent straight to a department (by the employee’s choice or
              automatically) that an admin then moved. {number(totals.routing.employee)} were chosen
              by the employee, {number(totals.routing.auto)} routed automatically and{' '}
              {number(totals.routing.triage)} went through review.
            </li>
            <li>
              {options.admin
                ? 'Tickets in restricted categories (such as payroll) are counted only in the reports of the departments that handle them.'
                : 'Restricted categories of your departments are included.'}
            </li>
            <li>
              Downloads hold up to {number(options.exportLimit)} tickets: number, dates, department,
              category, priority, status, who picked it up and the target results, never the issue
              text or who reported it. Every download is recorded in the audit log.
            </li>
          </ul>
        </details>
      </div>
    </div>
  );
}
