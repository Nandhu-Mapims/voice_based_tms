// Reports for heads of department (their departments) and admins (all departments; restricted
// categories only where they head the department). Every figure, the ticket list and the export
// use the same filters, so the numbers add up to the tickets listed.
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDate } from '../api.js';
import { PRIORITY_LABELS } from '../routing.jsx';
import { StatusBadge, errorText } from './common.jsx';

const STATUS_OPTIONS = [
  ['', 'Any status'],
  ['OPEN', 'Open (any open status)'],
  ['TRIAGE', 'Triage'],
  ['ASSIGNED', 'Assigned'],
  ['IN_PROGRESS', 'In progress'],
  ['INFO_REQUESTED', 'Waiting for employee'],
  ['RESOLVED', 'Resolved'],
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
const EMPTY = {
  from: '',
  to: '',
  department: '',
  category: '',
  hod: '',
  priority: '',
  status: '',
  sla: '',
  source: '',
  location: '',
};

const toQuery = (filters) =>
  new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
const hours = (value) => {
  if (value == null) return '—';
  if (value < 1) return `${Math.max(1, Math.round(value * 60))} min`;
  return value < 24 ? `${value.toFixed(1)} h` : `${(value / 24).toFixed(1)} days`;
};
const percent = (value) => (value == null ? '—' : `${value}%`);
const shortDay = (day) =>
  new Date(`${day}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

function Tile({ label, value, detail }) {
  return (
    <div className="tile">
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {detail && <small>{detail}</small>}
      </dd>
    </div>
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
  const H = 230;
  const M = { top: 14, right: 16, bottom: 28, left: 40 };
  const max = niceMax(Math.max(1, ...days.flatMap((d) => [d.opened, d.closed])));
  const x = (i) =>
    M.left +
    (days.length === 1
      ? (W - M.left - M.right) / 2
      : (i * (W - M.left - M.right)) / (days.length - 1));
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const ticks = [0, max / 2, max];
  const xLabels = [...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])];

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
    <figure className="chart">
      <figcaption>
        <strong>Tickets opened and closed per day</strong>
        <ul className="legend">
          {SERIES.map((s) => (
            <li key={s.key}>
              <svg width="18" height="8" aria-hidden="true">
                <line x1="1" y1="4" x2="17" y2="4" className={s.className} />
              </svg>
              {s.label}
            </li>
          ))}
        </ul>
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
            <polyline
              key={s.key}
              className={s.className}
              points={days.map((d, i) => `${x(i)},${y(d[s.key])}`).join(' ')}
            />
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
            <span>{shortDay(point.day)}</span>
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
                  <td>{shortDay(d.day)}</td>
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

/** One series of horizontal bars, the value at each bar's tip. */
function Bars({ title, rows }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <figure className="bars">
      <figcaption>
        <strong>{title}</strong>
      </figcaption>
      {!rows.length && <p>None.</p>}
      <dl>
        {rows.map((row) => (
          <div key={row.label} className="bar-row">
            <dt>{row.label}</dt>
            <dd>
              <span className="bar" style={{ width: `calc((100% - 3em) * ${row.n / max})` }} />
              <span className="bar-value">{row.n}</span>
            </dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

function Filters({ options, value, onApply, busy }) {
  const [form, setForm] = useState(value);
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  const categories = options.categories.filter(
    (c) => !form.department || String(c.department) === form.department,
  );
  const select = (field, label, choices) => (
    <label>
      {label}
      <select value={form[field]} onChange={set(field)}>
        {choices.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form
      className="report-filters"
      onSubmit={(event) => {
        event.preventDefault();
        onApply(form);
      }}
    >
      <label>
        From
        <input type="date" value={form.from} onChange={set('from')} />
      </label>
      <label>
        To
        <input type="date" value={form.to} onChange={set('to')} />
      </label>
      {select('department', 'Department', [
        ['', 'All departments'],
        ...options.departments.map((d) => [d._id, d.active ? d.name : `${d.name} (inactive)`]),
      ])}
      {select('category', 'Category', [
        ['', 'All categories'],
        ...categories.map((c) => [c._id, c.name]),
      ])}
      {select('hod', 'Owner (HoD)', [
        ['', 'Anyone'],
        ...options.heads.map((h) => [h._id, `${h.name} (${h.employeeId})`]),
      ])}
      {select('priority', 'Priority', [
        ['', 'Any'],
        ...Object.entries(PRIORITY_LABELS).map(([k, label]) => [k, label]),
      ])}
      {select('status', 'Status', STATUS_OPTIONS)}
      {select('sla', 'SLA', SLA_OPTIONS)}
      {select('source', 'Source', [
        ['', 'Voice or text'],
        ['VOICE', 'Voice'],
        ['TEXT', 'Typed'],
      ])}
      <label>
        Location contains
        <input value={form.location} maxLength={100} onChange={set('location')} />
      </label>
      <div className="actions">
        <button disabled={busy}>Show</button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setForm(EMPTY);
            onApply(EMPTY);
          }}
        >
          Clear filters
        </button>
      </div>
    </form>
  );
}

function TicketList({ api, t, query, notify }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  useEffect(() => {
    api
      .get(`/reports/tickets?${query}&page=${page}`)
      .then(setData)
      .catch((err) => notify(errorText(t, err)));
  }, [api, t, notify, query, page]);
  if (!data) return <p>…</p>;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return (
    <>
      <p>
        {data.total} ticket(s) opened in the period match these filters
        {pages > 1 && ` (page ${page} of ${pages})`}.
      </p>
      {data.rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Ticket</th>
                <th>Opened</th>
                <th>Department</th>
                <th>Category</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Owner</th>
                <th>SLA</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row._id}>
                  <td>
                    <a href={`#/ticket/${row._id}`}>{row.number}</a>
                  </td>
                  <td>{formatDate(row.createdAt)}</td>
                  <td>{row.department ?? 'Triage'}</td>
                  <td>{row.category ?? '—'}</td>
                  <td>{PRIORITY_LABELS[row.priority] ?? row.priority}</td>
                  <td>
                    <StatusBadge t={t} status={row.status} staff />
                  </td>
                  <td>{row.owner ?? '—'}</td>
                  <td>
                    {[
                      row.responseMissed && 'response missed',
                      row.resolutionMissed && 'resolution missed',
                    ]
                      .filter(Boolean)
                      .join(', ') || (row.resolutionDueAt ? 'on target' : '—')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="actions">
          <button className="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <button className="secondary" disabled={page === pages} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </>
  );
}

export function ReportsPage({ api, t, notify }) {
  const [options, setOptions] = useState(null);
  const [filters, setFilters] = useState(EMPTY);
  const [report, setReport] = useState(null);
  const query = useMemo(() => toQuery(filters), [filters]);
  // Waiting for the figures of newly applied filters.
  const busy = Boolean(report) && report.query !== query;

  useEffect(() => {
    api
      .get('/reports/options')
      .then(setOptions)
      .catch((err) => notify(errorText(t, err)));
  }, [api, t, notify]);

  useEffect(() => {
    api
      .get(`/reports/summary?${query}`)
      .then((data) => {
        setReport({ ...data, query });
        notify('');
      })
      .catch((err) => {
        setReport((current) => current && { ...current, query });
        notify(errorText(t, err));
      });
  }, [api, t, notify, query]);

  async function download(format) {
    try {
      await api.download(
        `/reports/export?${query}&format=${format}`,
        `tickets-${report.filters.from}-to-${report.filters.to}.${format}`,
      );
    } catch (err) {
      notify(errorText(t, err));
    }
  }

  if (!options || !report) return <section className="panel">…</section>;
  const { totals, backlog } = report;
  return (
    <>
      <section className="panel">
        <h2>Reports</h2>
        <p>
          {options.admin
            ? 'All departments. Tickets in restricted categories (such as payroll) are counted only in their own department’s reports.'
            : `Your department${options.departments.length > 1 ? 's' : ''}: ${options.departments.map((d) => d.name).join(', ')}.`}{' '}
          Figures cover tickets opened from {shortDay(report.filters.from)} to{' '}
          {shortDay(report.filters.to)}, except the backlog, which is what is open now.
        </p>
        <Filters
          key={query}
          options={options}
          value={{ ...EMPTY, ...filters }}
          busy={busy}
          onApply={(next) => setFilters({ ...next })}
        />
      </section>

      <section className="panel">
        <dl className="tiles">
          <Tile label="Opened" value={totals.opened} detail={`${totals.voice} by voice`} />
          <Tile label="Closed" value={totals.closed} detail="closed or cancelled in the period" />
          <Tile
            label="Open now"
            value={backlog.open}
            detail={`${backlog.overdue} overdue · ${backlog.triage} in triage`}
          />
          <Tile label="Median first response" value={hours(totals.firstResponseHours)} />
          <Tile label="Median resolution" value={hours(totals.resolutionHours)} />
          <Tile
            label="SLA missed"
            value={percent(totals.sla.missedRate)}
            detail={`${totals.sla.missed} of ${totals.sla.withTargets} with targets`}
          />
          <Tile
            label="Reopened"
            value={percent(totals.reopen.rate)}
            detail={`${totals.reopen.reopened} of ${totals.reopen.resolved} resolved`}
          />
          <Tile
            label="Transferred"
            value={percent(totals.transfer.rate)}
            detail={`${totals.transfer.transferred} ticket(s)`}
          />
          <Tile
            label="Routing overridden"
            value={percent(totals.routing.overrideRate)}
            detail={`${totals.routing.overridden} of ${totals.routing.auto} automatic · ${totals.routing.triage} via triage`}
          />
        </dl>
        <DailyChart days={report.days} />
        <div className="grid2">
          <Bars
            title="Open tickets by age"
            rows={backlog.ages.map((b) => ({ label: b.label, n: b.n }))}
          />
          <Bars
            title="Top categories"
            rows={report.topCategories.map((row) => ({
              label: row.category?.name ?? 'Not categorised (triage)',
              n: row.n,
            }))}
          />
        </div>
        <h3>By department</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Department</th>
                <th>Opened</th>
                <th>Still open</th>
                <th>Missed a target</th>
                <th>Median resolution</th>
              </tr>
            </thead>
            <tbody>
              {report.byDepartment.map((row) => (
                <tr key={row.department?._id ?? 'triage'}>
                  <td>{row.department?.name ?? 'Not yet routed (triage)'}</td>
                  <td>{row.opened}</td>
                  <td>{row.open}</td>
                  <td>{row.missed}</td>
                  <td>{hours(row.resolutionHours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details>
          <summary>How these figures are counted</summary>
          <ul>
            <li>Rates and medians are over the tickets opened in the period.</li>
            <li>
              Response and resolution times are elapsed hours from the department receiving the
              ticket, not working hours. Time waiting for the employee does not count against a
              target.
            </li>
            <li>Reopened: tickets reopened out of those resolved at least once.</li>
            <li>Transferred: tickets another department accepted from the first one.</li>
            <li>Routing overridden: automatic assignments an admin moved to another department.</li>
          </ul>
        </details>
      </section>

      <section className="panel">
        <div className="row">
          <h3>Tickets</h3>
          <div className="actions">
            <button className="secondary" onClick={() => download('csv')}>
              Export CSV
            </button>
            <button className="secondary" onClick={() => download('xlsx')}>
              Export Excel
            </button>
          </div>
        </div>
        <p>
          <small>
            Exports hold up to {options.exportLimit.toLocaleString('en-IN')} tickets: ticket number,
            dates, department, category, priority, status, owner and SLA results, never the issue
            text or who reported it. Every export is recorded in the audit log.
          </small>
        </p>
        <TicketList key={query} api={api} t={t} query={query} notify={notify} />
      </section>
    </>
  );
}
