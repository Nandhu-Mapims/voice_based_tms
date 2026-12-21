import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

const UNOWNED_TEXT = {
  TRIAGE_WAITING: 'waiting in triage',
  NO_STAFF: 'open in a department with no active staff',
  INACTIVE_ASSIGNEE: 'picked up by someone since deactivated',
  TRANSFER_NO_STAFF: 'transfer to a department with no active staff',
};

function Issue({ title, items, render, ok }) {
  return (
    <div className={items.length ? 'issue warn' : 'issue'}>
      <h4>
        {title}: {items.length}
      </h4>
      {items.length ? (
        <ul>
          {items.map((item) => (
            <li key={item._id}>{render(item)}</li>
          ))}
        </ul>
      ) : (
        <p>{ok}</p>
      )}
    </div>
  );
}

function Count({ label, value, bad }) {
  return (
    <div className={value && bad ? 'warn' : ''}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function ExceptionsPage({ api, notify }) {
  const [data, setData] = useState(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    api
      .get('/masters/exceptions')
      .then(setData)
      .catch((err) => notify(err.message));
  }, [api, notify, version]);

  if (!data) return <section className="panel">Loading…</section>;
  const department = (d) => `${d.name} (${d.code})`;
  return (
    <section className="panel">
      <div className="row">
        <h2>Master data exceptions</h2>
        <button className="secondary" onClick={() => setVersion((v) => v + 1)}>
          Refresh
        </button>
      </div>
      <p>
        Fix these before the pilot: every service department needs at least one active staff member,
        and every active category needs a department that has staff.
      </p>

      <Issue
        title="Service departments with no active staff (tickets go to triage)"
        items={data.departmentsWithoutStaff}
        render={department}
        ok="Every service department has active staff."
      />
      <Issue
        title="Categories whose tickets nobody can pick up"
        items={data.categoriesWithoutStaff}
        render={(c) =>
          `${c.name} (${c.code}) → ${c.department ? department(c.department) : 'no department'}`
        }
        ok="Every active category's department has staff."
      />
      <Issue
        title="Active categories pointing at an inactive or non-service department"
        items={data.categoriesOrphaned}
        render={(c) =>
          `${c.name} (${c.code}) → ${c.department ? department(c.department) : 'missing department'}`
        }
        ok="Every active category belongs to an active service department."
      />

      <h3>Tickets</h3>
      <Issue
        title="Tickets nobody is working on"
        items={data.unowned.tickets}
        render={(ticket) => (
          <>
            <a href={`#/ticket/${ticket._id}`}>{ticket.number}</a> – {UNOWNED_TEXT[ticket.reason]}
            {ticket.department && ` (${ticket.department})`}, opened {formatDate(ticket.createdAt)}
          </>
        )}
        ok="Every open ticket is with a department that has staff, and nothing has waited in triage for more than 4 hours."
      />
      {data.unowned.total > data.unowned.tickets.length && (
        <p className="warn">
          Showing the oldest {data.unowned.tickets.length} of {data.unowned.total}.
        </p>
      )}
      <dl className="stats">
        <Count label="In triage" value={data.triageQueue} />
        <Count
          label="Open, picked up by an inactive employee"
          value={data.openTicketsWithInactiveAssignee}
          bad
        />
      </dl>

      <h3>Employees</h3>
      <dl className="stats">
        <Count label="Active" value={data.employees.active} />
        <Count label="No mobile number" value={data.employees.withoutPhone} bad />
        <Count label="Mobile not verified" value={data.employees.phoneUnverified} />
        <Count label="No home department" value={data.employees.withoutDepartment} bad />
        <Count label="Still on the default password" value={data.employees.notActivated} />
      </dl>

      <h3>HR import</h3>
      <p className={data.importIsStale ? 'warn' : ''}>
        {data.lastImport
          ? `Last import ${formatDate(data.lastImport.committedAt)} (${data.lastImport.fileName}), ${data.lastImport.ageDays} day(s) ago.`
          : 'No HR import has been committed yet.'}
        {data.importIsStale && ' Import a current HR file.'}
      </p>
      {data.lastImport && (data.lastImport.errorRows > 0 || data.lastImport.duplicateRows > 0) && (
        <p className="warn">
          That file had {data.lastImport.errorRows ?? 0} row(s) that could not be imported
          {data.lastImport.duplicateRows
            ? `, ${data.lastImport.duplicateRows} of them sharing an employee ID with another row`
            : ''}
          . Ask HR to correct the source and import again.
        </p>
      )}
    </section>
  );
}
