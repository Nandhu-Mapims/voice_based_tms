// Business-hours arithmetic for SLA clocks. Pure. Times are Date objects (UTC); working hours are
// read in India Standard Time, which has no daylight saving, so a fixed offset is exact.
// Holidays are not modelled yet.

export const IST_OFFSET_MINUTES = 330;
const MINUTE = 60 * 1000;
const DAY_MINUTES = 24 * 60;
const MAX_DAYS = 800; // guards the loops against a calendar with no working time

/** { always: true } or { days: [0-6], start: 'HH:MM', end: 'HH:MM' | '24:00' } */
export const ALWAYS = Object.freeze({ always: true });

const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** True when the calendar describes some working time every week. */
export function isValidHours(hours) {
  if (hours?.always) return true;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  return (
    Array.isArray(hours?.days) &&
    hours.days.length > 0 &&
    hours.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
    time.test(hours.start ?? '') &&
    (time.test(hours.end ?? '') || hours.end === '24:00') &&
    toMinutes(hours.end) > toMinutes(hours.start)
  );
}

// Minutes since the Unix epoch in India time, and the working window of a local day.
const localMinutes = (date) => Math.floor(date.getTime() / MINUTE) + IST_OFFSET_MINUTES;
const fromLocal = (minutes) => new Date((minutes - IST_OFFSET_MINUTES) * MINUTE);
function windowOf(dayIndex, hours) {
  // Day 0 of the epoch (1 Jan 1970) was a Thursday.
  const weekday = (((dayIndex + 4) % 7) + 7) % 7;
  if (!hours.days.includes(weekday)) return null;
  const base = dayIndex * DAY_MINUTES;
  return [base + toMinutes(hours.start), base + toMinutes(hours.end)];
}

/** The moment `minutes` working minutes after `start`. */
export function addBusinessMinutes(start, minutes, hours) {
  if (hours.always) return new Date(start.getTime() + minutes * MINUTE);
  let now = localMinutes(start);
  let left = Math.max(0, minutes);
  for (let day = Math.floor(now / DAY_MINUTES), n = 0; n < MAX_DAYS; day++, n++) {
    const window = windowOf(day, hours);
    if (!window) continue;
    const from = Math.max(now, window[0]);
    if (from >= window[1]) continue;
    if (from + left <= window[1]) return fromLocal(from + left);
    left -= window[1] - from;
    now = window[1];
  }
  throw new Error('The working hours leave no time to count');
}

/** Working minutes between two moments (0 if `to` is not after `from`). */
export function businessMinutesBetween(from, to, hours) {
  if (to <= from) return 0;
  if (hours.always) return Math.floor((to - from) / MINUTE);
  const a = localMinutes(from);
  const b = localMinutes(to);
  let total = 0;
  for (let day = Math.floor(a / DAY_MINUTES); day <= Math.floor(b / DAY_MINUTES); day++) {
    const window = windowOf(day, hours);
    if (!window) continue;
    total += Math.max(0, Math.min(b, window[1]) - Math.max(a, window[0]));
  }
  return total;
}
