import { useEffect, useState } from 'react';
import { formatDate } from '../api.js';

const SUMMARY_LABELS = [
  ['rows', 'Rows in file'],
  ['errors', 'Rows with problems (skipped)'],
  ['create', 'New employees'],
  ['update', 'Employees updated'],
  ['unchanged', 'Unchanged'],
  ['deactivate', 'To deactivate'],
  ['reactivate', 'To reactivate'],
  ['skippedInactive', 'Leavers not in the system (ignored)'],
  ['missingFromFile', 'Active employees missing from this file'],
  ['newDepartments', 'New home departments'],
  ['departmentChanges', 'Department changes'],
  ['openTicketsToMove', 'Open tickets that will move'],
];

const splitValues = (text) =>
  text
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

function Preview({ preview, run, api, notify, onDone }) {
  const [busy, setBusy] = useState(false);
  const { summary, samples } = preview;

  async function act(action) {
    setBusy(true);
    notify('');
    try {
      await action();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  const commit = () =>
    act(async () => {
      if (
        !window.confirm(
          `Import ${summary.create} new and ${summary.update} updated employee(s)` +
            (summary.deactivate ? ` and deactivate ${summary.deactivate}` : '') +
            '?',
        )
      )
        return;
      const result = await api.post(`/imports/${run.id}/commit`);
      notify(
        `Import committed: ${result.inserted} added, ${result.updated} updated, ${result.deactivated} deactivated, ` +
          `${result.reactivated} reactivated, ${result.departmentsCreated} department(s) created, ` +
          `${result.ticketsMoved} ticket(s) moved.`,
      );
      onDone();
    });

  return (
    <div className="detail">
      <h3>Preview</h3>
      <p>Nothing has been saved yet. Check these numbers before committing.</p>
      <dl className="stats">
        {SUMMARY_LABELS.map(([key, label]) => (
          <div
            key={key}
            className={summary[key] && ['errors', 'deactivate'].includes(key) ? 'warn' : ''}
          >
            <dt>{label}</dt>
            <dd>{summary[key]}</dd>
          </div>
        ))}
        <div>
          <dt>Mobile numbers (active rows)</dt>
          <dd>
            {summary.phones.present} present, {summary.phones.missing} missing,{' '}
            {summary.phones.invalid} invalid
          </dd>
        </div>
      </dl>
      {summary.phones.missing > 0 && (
        <p>
          This file does not give a mobile number for everyone. Numbers are needed for WhatsApp
          alerts later; confirm the approved source with HR.
        </p>
      )}
      {summary.missingFromFile > 0 && !run.options?.deactivateMissing && (
        <p>
          {summary.missingFromFile} active employee(s) from earlier imports are not in this file.
          They stay active unless you tick “Deactivate employees missing from this file”.
        </p>
      )}

      {samples.hodLeavers.length > 0 && (
        <>
          <h4 className="warn">HoDs leaving</h4>
          <ul>
            {samples.hodLeavers.map((l) => (
              <li key={l.employeeId}>
                {l.name} ({l.employeeId}): {l.posts.join(', ')}. Their open tickets move to the
                backup HoD, or to triage.
              </li>
            ))}
          </ul>
        </>
      )}
      <PreviewList
        title="Problems (rows skipped)"
        itemKey={(item) => item.row}
        items={preview.errors}
        render={(e) =>
          `Row ${e.row}${e.employeeId ? ` (${e.employeeId})` : ''}: ${e.problems.join('; ')}`
        }
      />
      <PreviewList
        title="Warnings"
        itemKey={(item) => item.row}
        items={preview.warnings}
        render={(w) => `Row ${w.row} (${w.employeeId ?? '—'}): ${w.warnings.join('; ')}`}
      />
      <PreviewList
        title="New employees"
        itemKey={(item) => item.row}
        items={samples.creates}
        render={(c) => `${c.employeeId} · ${c.name}${c.department ? ` · ${c.department}` : ''}`}
      />
      <PreviewList
        title="Updates"
        itemKey={(item) => item.row}
        items={samples.updates}
        render={(u) =>
          `${u.employeeId} · ${u.name}: ` +
          Object.entries(u.changes)
            .map(([field, c]) => `${field} ${c.from ?? '—'} → ${c.to}`)
            .join('; ')
        }
      />
      <PreviewList
        title="Deactivations"
        itemKey={(item) => item.employeeId}
        items={samples.deactivations}
        render={(d) => `${d.employeeId} · ${d.name} — ${d.reason}`}
      />
      <PreviewList
        title="Reactivations"
        itemKey={(item) => item.employeeId}
        items={samples.reactivations}
        render={(r) => `${r.employeeId} · ${r.name}`}
      />
      <PreviewList
        title="New home departments"
        itemKey={(item) => item.code}
        items={samples.newDepartments}
        render={(d) => `${d.name} (${d.code})`}
      />

      <div className="actions">
        <button disabled={busy || summary.valid === 0} onClick={commit}>
          Commit import
        </button>
        {(summary.errors > 0 || summary.warnings > 0) && (
          <button
            className="secondary"
            disabled={busy}
            onClick={() =>
              act(() =>
                api.download(`/imports/${run.id}/issues.csv`, `import-issues-${run.id}.csv`),
              )
            }
          >
            Download problem rows (CSV)
          </button>
        )}
        <button
          className="secondary"
          disabled={busy}
          onClick={() =>
            act(async () => {
              await api.post(`/imports/${run.id}/discard`);
              notify('Import discarded.');
              onDone();
            })
          }
        >
          Discard
        </button>
      </div>
    </div>
  );
}

function PreviewList({ title, items, render, itemKey }) {
  if (!items?.length) return null;
  return (
    <details>
      <summary>
        {title} ({items.length}
        {items.length >= 200 ? '+' : ''})
      </summary>
      <ul className="history">
        {items.map((item) => (
          <li key={itemKey(item)}>{render(item)}</li>
        ))}
      </ul>
    </details>
  );
}

export function ImportPage({ api, notify }) {
  const [fields, setFields] = useState([]);
  const [history, setHistory] = useState([]);
  const [file, setFile] = useState(null);
  const [run, setRun] = useState(null);
  const [mapping, setMapping] = useState({});
  const [options, setOptions] = useState({
    deactivateMissing: false,
    activeValues: '',
    inactiveValues: '',
  });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    Promise.all([api.get('/imports/fields'), api.get('/imports')])
      .then(([fieldList, runs]) => {
        setFields(fieldList);
        setHistory(runs);
      })
      .catch((err) => notify(err.message));
  }, [api, notify, version]);

  async function act(action) {
    setBusy(true);
    notify('');
    try {
      await action();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  const upload = (event) => {
    event.preventDefault();
    act(async () => {
      const form = new FormData();
      form.append('file', file);
      const uploaded = await api.post('/imports/employees', form);
      setRun(uploaded);
      setMapping(uploaded.suggestedMapping);
      setPreview(null);
      if (uploaded.alreadyImported)
        notify(
          `This exact file was already imported on ${formatDate(uploaded.alreadyImported.committedAt)}.`,
        );
    });
  };

  const requestPreview = (event) => {
    event.preventDefault();
    act(async () => {
      const body = {
        mapping,
        options: {
          deactivateMissing: options.deactivateMissing,
          ...(options.activeValues.trim() && { activeValues: splitValues(options.activeValues) }),
          ...(options.inactiveValues.trim() && {
            inactiveValues: splitValues(options.inactiveValues),
          }),
        },
      };
      setPreview(await api.post(`/imports/${run.id}/preview`, body));
      setRun({ ...run, options: body.options });
    });
  };

  const finish = () => {
    setRun(null);
    setPreview(null);
    setFile(null);
    setVersion((v) => v + 1);
  };

  return (
    <section className="panel">
      <h2>HR employee import</h2>
      <p>
        Upload the HR export (.xlsx or .csv, first sheet, one header row). Format the employee ID
        column as text in Excel so leading zeros are kept. Employees are matched on employee ID;
        roles, passwords and admin-entered mobile numbers are never changed by an import.
      </p>

      {!run && (
        <form className="inline" onSubmit={upload}>
          <label>
            HR file
            <input
              type="file"
              accept=".xlsx,.csv"
              required
              onChange={(e) => setFile(e.target.files[0] ?? null)}
            />
          </label>
          <button disabled={busy || !file}>Upload</button>
        </form>
      )}

      {run && (
        <form className="detail" onSubmit={requestPreview}>
          <h3>
            Map columns — {run.fileName} ({run.rowCount} rows)
          </h3>
          <div className="grid2">
            {fields.map((field) => (
              <label key={field.key}>
                {field.label}
                {field.required && ' *'}
                <select
                  value={mapping[field.key] ?? ''}
                  required={field.required}
                  onChange={(e) =>
                    setMapping({ ...mapping, [field.key]: e.target.value || undefined })
                  }
                >
                  <option value="">— not in file —</option>
                  {run.headers.map((header) => (
                    <option key={header} value={header}>
                      {header}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="table-wrap">
            <table>
              <caption>First rows of the file</caption>
              <thead>
                <tr>
                  {run.headers.map((header) => (
                    <th key={header}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {run.sampleRows.map((row, index) => (
                  <tr key={run.sampleRowNumbers[index]}>
                    {run.headers.map((header, column) => (
                      <td key={header}>{row[column]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={options.deactivateMissing}
              onChange={(e) => setOptions({ ...options, deactivateMissing: e.target.checked })}
            />
            Deactivate employees missing from this file (only for a complete staff export)
          </label>
          {mapping.status && (
            <details>
              <summary>Status values</summary>
              <p>
                Comma-separated, case-insensitive. Leave blank for the defaults (active: active,
                working, in service, yes; inactive: left, resigned, relieved, terminated, retired,
                absconding, inactive, no).
              </p>
              <div className="grid2">
                <label>
                  Values meaning active
                  <input
                    value={options.activeValues}
                    onChange={(e) => setOptions({ ...options, activeValues: e.target.value })}
                  />
                </label>
                <label>
                  Values meaning left / inactive
                  <input
                    value={options.inactiveValues}
                    onChange={(e) => setOptions({ ...options, inactiveValues: e.target.value })}
                  />
                </label>
              </div>
            </details>
          )}
          <div className="actions">
            <button disabled={busy}>Preview import</button>
            <button type="button" className="secondary" disabled={busy} onClick={finish}>
              Start over
            </button>
          </div>
        </form>
      )}

      {run && preview && (
        <Preview preview={preview} run={run} api={api} notify={notify} onDone={finish} />
      )}

      <h3>Recent imports</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Uploaded</th>
              <th>File</th>
              <th>Status</th>
              <th>Result</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            {history.map((h) => (
              <tr key={h._id}>
                <td>{formatDate(h.createdAt)}</td>
                <td>{h.fileName}</td>
                <td>{h.status.toLowerCase()}</td>
                <td>
                  {h.result
                    ? `${h.result.inserted} added, ${h.result.updated} updated, ${h.result.deactivated} deactivated`
                    : (h.failure ?? '—')}
                </td>
                <td>{h.committedBy?.name ?? h.uploadedBy?.name ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
