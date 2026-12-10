// Input validation helpers shared by the API (t3) and the booking page logic.

export const SLOT_STARTS: readonly string[] = Object.freeze([
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
]);

/** '08:00' -> '09:00'. Expects a value in SLOT_STARTS. */
export function slotEnd(start: string): string {
  const hour = Number.parseInt(start.slice(0, 2), 10);
  return `${String(hour + 1).padStart(2, '0')}:00`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for 'YYYY-MM-DD' strings that are real calendar dates (e.g. 2025-02-30 is invalid). */
export function isValidDate(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/** True if s is one of the 14 slot start times. */
export function isValidStart(s: unknown): boolean {
  return typeof s === 'string' && SLOT_STARTS.includes(s);
}

/** Returns the trimmed name, or null if not a string, empty after trim, or longer than 50 chars. */
export function validateName(n: unknown): string | null {
  if (typeof n !== 'string') return null;
  const trimmed = n.trim();
  if (trimmed.length === 0 || trimmed.length > 50) return null;
  return trimmed;
}

/** Positive integer from a number or a numeric string, else null. */
export function parseId(v: unknown): number | null {
  if (typeof v === 'number') {
    return Number.isSafeInteger(v) && v > 0 ? v : null;
  }
  if (typeof v === 'string') {
    if (!/^\d+$/.test(v)) return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}