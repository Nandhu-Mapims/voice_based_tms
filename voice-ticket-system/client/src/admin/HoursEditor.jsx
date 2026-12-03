// Working hours for SLA clocks: 24×7, or days of the week with a start and end time (India time).
// `allowDefault` adds "use the SLA policy's default hours" (stored as null).

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const hoursMode = (hours) =>
  hours?.always ? 'always' : hours?.days?.length ? 'custom' : 'default';

/** The value to send to the API. */
export function hoursValue(mode, hours) {
  if (mode === 'default') return null;
  if (mode === 'always') return { always: true };
  return { days: hours.days, start: hours.start, end: hours.end };
}

export function describeHours(hours) {
  if (hours?.always) return '24×7';
  if (!hours?.days?.length) return 'SLA policy default';
  return `${hours.days.map((d) => DAYS[d]).join(', ')} ${hours.start}–${hours.end}`;
}

export function HoursEditor({ legend, mode, hours, onChange, allowDefault }) {
  const set = (fields) => onChange(mode, { ...hours, ...fields });
  const toggleDay = (day) =>
    set({
      days: hours.days.includes(day)
        ? hours.days.filter((d) => d !== day)
        : [...hours.days, day].sort((a, b) => a - b),
    });
  return (
    <fieldset className="hours">
      <legend>{legend}</legend>
      <div className="choices-row">
        {[
          ...(allowDefault ? [['default', 'SLA policy default']] : []),
          ['always', '24×7'],
          ['custom', 'Set days and times'],
        ].map(([value, label]) => (
          <label key={value} className="chip">
            <input type="radio" checked={mode === value} onChange={() => onChange(value, hours)} />
            {label}
          </label>
        ))}
      </div>
      {mode === 'custom' && (
        <>
          <div className="choices-row" role="group" aria-label="Working days">
            {DAYS.map((name, day) => (
              <button
                key={name}
                type="button"
                className="chip"
                aria-pressed={hours.days.includes(day)}
                onClick={() => toggleDay(day)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="grid2">
            <label>
              Opens
              <input
                type="time"
                required
                value={hours.start}
                onChange={(e) => set({ start: e.target.value })}
              />
            </label>
            <label>
              Closes (24:00 for midnight)
              <input
                required
                pattern="([01]\d|2[0-3]):[0-5]\d|24:00"
                value={hours.end}
                onChange={(e) => set({ end: e.target.value })}
              />
            </label>
          </div>
        </>
      )}
    </fieldset>
  );
}

export const initialHours = (hours) => ({
  days: hours?.days?.length ? hours.days : [1, 2, 3, 4, 5, 6],
  start: hours?.start ?? '08:00',
  end: hours?.end ?? '20:00',
});
