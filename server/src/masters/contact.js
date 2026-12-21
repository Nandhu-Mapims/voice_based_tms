// Indian mobile numbers are stored as +91 followed by 10 digits starting 6–9.
const MOBILE = /^(?:\+91|0091|91|0)?([6-9]\d{9})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** @returns {{ value: string | null, invalid?: boolean }} */
export function normalizeMobile(raw) {
  const compact = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (!compact) return { value: null };
  const match = MOBILE.exec(compact);
  return match ? { value: `+91${match[1]}` } : { value: null, invalid: true };
}

/** For showing a number back: +91 ••••• •3210 */
export const maskPhone = (phone) =>
  phone ? `${phone.slice(0, 3)} ••••• •${phone.slice(-4)}` : null;

/** @returns {{ value: string | null, invalid?: boolean }} */
export function normalizeEmail(raw) {
  const value = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (!value) return { value: null };
  return EMAIL.test(value) && value.length <= 200 ? { value } : { value: null, invalid: true };
}
