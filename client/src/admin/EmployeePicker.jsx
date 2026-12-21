import { useState } from 'react';

/** Search active employees by ID or name and pick one. */
export function EmployeePicker({ api, onPick, label = 'Find employee' }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');

  async function search(event) {
    event.preventDefault();
    setError('');
    try {
      const page = await api.get(`/employees?status=active&q=${encodeURIComponent(query.trim())}`);
      setResults(page.items);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="picker">
      <form className="inline" onSubmit={search}>
        <label>
          {label}
          <input
            value={query}
            placeholder="Employee ID or name"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button className="secondary" disabled={!query.trim()}>
          Search
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {results && !results.length && <p>No active employee matches.</p>}
      {results?.length > 0 && (
        <ul className="choices">
          {results.map((employee) => (
            <li key={employee._id}>
              <button
                type="button"
                className="link"
                onClick={() => {
                  onPick(employee);
                  setResults(null);
                }}
              >
                {employee.employeeId} · {employee.name}
                {employee.department ? ` · ${employee.department.name}` : ''}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
