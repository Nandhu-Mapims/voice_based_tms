import { useEffect, useState } from 'react';
import { PRIORITY_LABELS } from '../routing.jsx';
import { Reveal } from '../pages/common.jsx';

const EMPTY = {
  code: '',
  name: '',
  department: '',
  keywords: '',
  autoRoute: true,
  priority: 'NORMAL',
  restricted: false,
  responseMinutes: '',
  resolutionMinutes: '',
  active: true,
};
const toForm = (c) => ({
  code: c.code,
  name: c.name,
  department: c.department?._id ?? '',
  keywords: (c.keywords ?? []).join('\n'),
  autoRoute: c.autoRoute !== false,
  priority: c.priority ?? 'NORMAL',
  restricted: Boolean(c.restricted),
  responseMinutes: c.sla?.responseMinutes ?? '',
  resolutionMinutes: c.sla?.resolutionMinutes ?? '',
  active: c.active,
});
const minutesText = (m) => (m % 60 === 0 ? `${m / 60} h` : `${m} min`);
const parseKeywords = (text) =>
  text
    .split(/[\n,]/)
    .map((k) => k.trim())
    .filter(Boolean);

export function CategoriesPage({ api, notify }) {
  const [categories, setCategories] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [editing, setEditing] = useState(null); // null, 'new' or a category id
  const [form, setForm] = useState(EMPTY);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    Promise.all([api.get('/categories'), api.get('/departments?receiving=true')])
      .then(([categoryList, departmentList]) => {
        setCategories(categoryList);
        setDepartments(departmentList);
      })
      .catch((err) => notify(err.message));
  }, [api, notify, version]);

  async function save(event) {
    event.preventDefault();
    notify('');
    const body = {
      name: form.name,
      department: form.department,
      keywords: parseKeywords(form.keywords),
      autoRoute: form.autoRoute,
      priority: form.priority,
      restricted: form.restricted,
      // Both blank: the SLA policy's targets for the ticket's priority apply.
      sla:
        form.responseMinutes === '' && form.resolutionMinutes === ''
          ? null
          : {
              responseMinutes: Number(form.responseMinutes),
              resolutionMinutes: Number(form.resolutionMinutes),
            },
      active: form.active,
    };
    try {
      if (editing === 'new') await api.post('/categories', { ...body, code: form.code });
      else await api.patch(`/categories/${editing}`, body);
      notify('Category saved.');
      setEditing(null);
      setVersion((v) => v + 1);
    } catch (err) {
      notify(err.message);
    }
  }

  return (
    <section className="panel">
      <div className="row">
        <h2>Categories</h2>
        <button
          onClick={() => {
            setEditing('new');
            setForm(EMPTY);
          }}
        >
          New category
        </button>
      </div>
      <p>
        Each category belongs to one service department. Keywords and phrases (English, Tamil,
        Tanglish) decide routing: a phrase of several words counts more than a single word, and a
        lone place word such as “lab” or “ICU” is ignored. A ticket is assigned only when one
        department clearly matches; anything else goes to triage. Spelling variants and thresholds
        are on the Routing page.
      </p>

      {editing && (
        <Reveal key={editing}>
          <form className="detail" onSubmit={save}>
            <h3>{editing === 'new' ? 'New category' : `Edit ${form.code}`}</h3>
            <div className="grid2">
              {editing === 'new' && (
                <label>
                  Code
                  <input
                    required
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                  />
                </label>
              )}
              <label>
                Name
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </label>
              <label>
                Receiving department
                <select
                  required
                  value={form.department}
                  onChange={(e) => setForm({ ...form, department: e.target.value })}
                >
                  <option value="">Choose…</option>
                  {departments.map((d) => (
                    <option key={d._id} value={d._id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Keywords and synonyms (one per line or comma-separated)
              <textarea
                rows="6"
                value={form.keywords}
                onChange={(e) => setForm({ ...form, keywords: e.target.value })}
              />
            </label>
            <div className="grid2">
              <label>
                Starting priority
                <select
                  value={form.priority}
                  onChange={(e) => setForm({ ...form, priority: e.target.value })}
                >
                  {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Response target (working minutes, blank = SLA policy)
                <input
                  type="number"
                  min="1"
                  value={form.responseMinutes}
                  onChange={(e) => setForm({ ...form, responseMinutes: e.target.value })}
                />
              </label>
              <label>
                Resolution target (working minutes, blank = SLA policy)
                <input
                  type="number"
                  min="1"
                  value={form.resolutionMinutes}
                  onChange={(e) => setForm({ ...form, resolutionMinutes: e.target.value })}
                />
              </label>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={form.restricted}
                onChange={(e) => setForm({ ...form, restricted: e.target.checked })}
              />
              Restricted (HR, payroll and similar): only the receiving department reads these
              tickets; other admins see routing data only, and they stay out of routing review
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.autoRoute}
                onChange={(e) => setForm({ ...form, autoRoute: e.target.checked })}
              />
              Assign automatically when clearly matched (untick for sensitive or easily confused
              categories: they always go to triage)
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm({ ...form, active: e.target.checked })}
              />
              Active
            </label>
            <div className="actions">
              <button>Save</button>
              <button type="button" className="secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </form>
        </Reveal>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Department</th>
              <th>Keywords</th>
              <th>Routing</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => (
              <tr key={c._id}>
                <td>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setEditing(c._id);
                      setForm(toForm(c));
                    }}
                  >
                    {c.code}
                  </button>
                </td>
                <td>{c.name}</td>
                <td>{c.department?.name}</td>
                <td>
                  <span className="keywords">{c.keywords.join(', ')}</span>
                </td>
                <td>
                  {c.autoRoute === false ? 'Always triage' : 'Automatic'}
                  {c.priority && c.priority !== 'NORMAL' && ` · ${PRIORITY_LABELS[c.priority]}`}
                  {c.restricted && ' · Restricted'}
                  {c.sla?.responseMinutes &&
                    ` · SLA ${minutesText(c.sla.responseMinutes)} / ${minutesText(c.sla.resolutionMinutes)}`}
                </td>
                <td>{c.active ? 'Active' : 'Inactive'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
