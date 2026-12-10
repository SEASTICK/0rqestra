// Pure booking rules: no database access here.

export const SLOT_STARTS: readonly string[] = Array.from({ length: 14 }, (_, i) =>
  `${String(8 + i).padStart(2, '0')}:00`
);

/** '08:00' -> '09:00' */
export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2));
  return `${String(hour + 1).padStart(2, '0')}:00`;
}

/** True for a YYYY-MM-DD string that is a real calendar date. */
export function isValidDate(s: unknown): boolean {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC treats years 0..99 as 1900..1999; correct that explicitly.
  d.setUTCFullYear(year);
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

/** Returns an error message, or null when the name is valid. */
export function validateName(v: unknown): string | null {
  if (typeof v !== 'string') return 'name must be a string';
  const trimmed = v.trim();
  if (trimmed.length === 0) return 'name is required';
  if (trimmed.length > 50) return 'name must be at most 50 characters';
  return null;
}

/** Returns a positive integer, or null. Accepts a number or a digit-only string. */
export function parseId(v: unknown): number | null {
  let n: number;
  if (typeof v === 'number') {
    n = v;
  } else if (typeof v === 'string' && /^\d+$/.test(v)) {
    n = Number(v);
  } else {
    return null;
  }
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}