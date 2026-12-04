import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

const UNOWNED_TEXT = {
  TRIAGE_WAITING: 'waiting in triage',
  NO_OWNER: 'open with no owner',
  INACTIVE_OWNER: 'owner deactivated',
  INACTIVE_ASSIGNEE: 'delegate deactivated',
  TRANSFER_NO_OWNER: 'transfer to a department with no HoD',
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
        Fix these before the pilot: every service department needs an active HoD and a backup, and
        every active category needs an owner.
      </p>

      <Issue
        title="Service departments with no active HoD or backup (tickets go to triage)"
        items={data.departmentsWithoutOwner}
        render={department}
        ok="Every service department has an owner."
      />
      <Issue
        title="Categories whose tickets cannot be assigned"
        items={data.categoriesWithoutOwner}
        render={(c) =>
          `${c.name} (${c.code}) → ${c.department ? department(c.department) : 'no department'}`
        }
        ok="Every active category has an owner."
      />
      <Issue
        title="Active categories pointing at an inactive or non-service department"
        items={data.categoriesOrphaned}
        render={(c) =>
          `${c.name} (${c.code}) → ${c.department ? department(c.department) : 'missing department'}`
        }
        ok="Every active category belongs to an active service department."
      />
      <Issue
        title="Service departments without a backup HoD"
        items={data.departmentsWithoutBackup}
        render={department}
        ok="Every service department with a HoD also has a backup."
      />
      <Issue
        title="Departments naming an inactive HoD or backup"
        items={data.departmentsWithInactiveHod}
        render={department}
        ok="None."
      />
      <Issue
        title="Employees with the HoD role but no current post"
        items={data.hodRoleWithoutPost}
        render={(e) => `${e.name} (${e.employeeId})`}
        ok="None."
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
        ok="Every open ticket has an active owner, and nothing has waited in triage for more than 4 hours."
      />
      {data.unowned.total > data.unowned.tickets.length && (
        <p className="warn">
          Showing the oldest {data.unowned.tickets.length} of {data.unowned.total}.
        </p>
      )}
      <dl className="stats">
        <Count label="In triage" value={data.triageQueue} />
        <Count
          label="Open, held by an inactive employee"
          value={data.openTicketsWithInactiveOwner}
          bad
        />
        <Count label="Open, no owner" value={data.openTicketsWithoutOwner} bad />
      </dl>

      <h3>Employees</h3>
      <dl className="stats">
        <Count label="Active" value={data.employees.active} />
        <Count label="No mobile number" value={data.employees.withoutPhone} bad />
        <Count label="Mobile not verified" value={data.employees.phoneUnverified} />
        <Count label="No home department" value={data.employees.withoutDepartment} bad />
        <Count label="Sign-in not activated" value={data.employees.notActivated} />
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
