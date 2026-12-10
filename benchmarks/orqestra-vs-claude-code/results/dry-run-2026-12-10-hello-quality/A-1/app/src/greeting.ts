export const MAX_NAME_LENGTH = 50;

export type GreetingResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

export function greet(name: unknown): GreetingResult {
  if (name === undefined || name === null) {
    return { ok: true, message: "hello" };
  }
  if (typeof name !== "string") {
    return { ok: false, error: "name must be a single string" };
  }
  if (name.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      error: `name must be at most ${MAX_NAME_LENGTH} characters`,
    };
  }
  const trimmed = name.trim();
  return { ok: true, message: trimmed === "" ? "hello" : `hello ${trimmed}` };
}
