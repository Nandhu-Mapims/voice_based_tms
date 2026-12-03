import { useEffect, useState } from 'react';

const EMPTY = { code: '', name: '', department: '', keywords: '', active: true };
const toForm = (c) => ({
  code: c.code,
  name: c.name,
  department: c.department?._id ?? '',
  keywords: (c.keywords ?? []).join('\n'),
  active: c.active,
});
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
        Each category belongs to one service department. Keywords and synonyms (English, Tamil,
        Tanglish) decide routing: a ticket is auto-assigned only when one category clearly matches;
        anything else goes to triage.
      </p>

      {editing && (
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
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Department</th>
              <th>Keywords</th>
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
                <td>{c.keywords.join(', ')}</td>
                <td>{c.active ? 'Active' : 'Inactive'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
