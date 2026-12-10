export const SLOT_STARTS: string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2));
  return `${String(hour + 1).padStart(2, '0')}:00`;
}

export function isValidDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const year = Number(v.slice(0, 4));
  const month = Number(v.slice(5, 7));
  const day = Number(v.slice(8, 10));
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function isValidStart(v: unknown): v is string {
  return typeof v === 'string' && SLOT_STARTS.includes(v);
}

/**
 * Parses a positive integer id from a number or a decimal string.
 * Returns null when the value is not a valid id.
 */
export function parseId(v: unknown): number | null {
  if (typeof v === 'number') {
    return Number.isSafeInteger(v) && v > 0 ? v : null;
  }
  if (typeof v === 'string' && /^[1-9]\d*$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export const NAME_MAX_LENGTH = 50;

/**
 * Returns the trimmed name when it is a non-empty string of at most
 * 50 characters after trimming, otherwise null.
 */
export function validateName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const name = v.trim();
  if (name.length === 0 || name.length > NAME_MAX_LENGTH) return null;
  return name;
}