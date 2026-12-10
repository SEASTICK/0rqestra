export const SLOT_STARTS: readonly string[] = Object.freeze([
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
]);

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

export function isValidDate(s: unknown): s is string {
  if (typeof s !== 'string' || s.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return false;
  }

  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));

  // setUTCFullYear preserves years below 100.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

export function isValidStart(s: unknown): s is string {
  return typeof s === 'string' && SLOT_STARTS.includes(s);
}

export function validateName(s: unknown): string | null {
  if (typeof s !== 'string') {
    return 'Name must be a string.';
  }

  const name = s.trim();
  if (name.length === 0) {
    return 'Name is required.';
  }
  if (name.length > 50) {
    return 'Name must be at most 50 characters.';
  }
  return null;
}

export function parseId(v: unknown): number | null {
  if (typeof v === 'string' && v.length > 0 && !/[^0-9]/.test(v)) {
    v = Number(v);
  }

  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
}