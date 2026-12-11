// node:util for the browser.
export function promisify<T>(fn: (...args: unknown[]) => void): (...args: unknown[]) => Promise<T> {
  return (...args) => new Promise((resolve, reject) => fn(...args, (error: Error | null, value: T) => (error ? reject(error) : resolve(value))));
}
export function inspect(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}
export function format(...args: unknown[]): string {
  return args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" ");
}
export const types = { isPromise: (v: unknown) => v instanceof Promise };
export const TextEncoder = globalThis.TextEncoder;
export const TextDecoder = globalThis.TextDecoder;
export default { promisify, inspect, format, types, TextEncoder, TextDecoder };
