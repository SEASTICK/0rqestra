import { describe, expect, it } from "vitest";
import { integrationCheck } from "./execution.js";
import { callMismatches, callsOf, exportedFunctions } from "./signatures.js";

// The shape of a real mismatch: the API task guessed that deleteBooking returns whether it deleted, while the database
// task wrote it to return nothing (it throws when the booking is missing). Both files pass the name check.
const BOOKINGS = `import type { DatabaseSync } from "node:sqlite";
export function deleteBooking(db: DatabaseSync, id: unknown): void {
  const bookingId = Number(id);
  const result = db.prepare("DELETE FROM bookings WHERE id = ?").run(bookingId);
  if (result.changes === 0) throw new Error("not found");
}
export function createBooking(db: DatabaseSync, input: { courtId: number; date: string }, now?: Date) {
  return { id: 1, ...input, at: (now ?? new Date()).toISOString() };
}
`;
const APP_MISMATCH = `import { deleteBooking, createBooking } from "./bookings.ts";
app.delete("/api/bookings/:id", (req, res) => {
  const deleted = deleteBooking(db, req.params.id);
  if (!deleted) { res.status(404).json({ error: "Booking not found" }); return; }
  res.status(204).end();
});
app.post("/api/bookings", (req, res) => { res.status(201).json(createBooking(db, req.body)); });
`;
const APP_FITS = `import { deleteBooking as removeBooking, createBooking } from "./bookings.ts";
app.delete("/api/bookings/:id", (req, res) => {
  try { removeBooking(db, req.params.id); } catch { res.status(404).json({ error: "Booking not found" }); return; }
  res.status(204).end();
});
app.post("/api/bookings", (req, res) => { const b = createBooking(db, req.body, new Date()); res.status(201).json(b); });
`;

describe("exported function signatures, read without a compiler", () => {
  it("reads parameter counts and whether a function returns a value", () => {
    const sigs = exportedFunctions(BOOKINGS);
    expect(sigs.get("deleteBooking")).toEqual({ min: 2, max: 2, returnsValue: false });
    expect(sigs.get("createBooking")).toEqual({ min: 2, max: 3, returnsValue: true });
  });

  it("reads const arrow functions, defaults, rest parameters and bodies without a value", () => {
    const sigs = exportedFunctions(`export const log = (msg: string, level = "info"): void => { console.log(level, msg); };
export const sum = (...xs: number[]) => xs.reduce((a, b) => a + b, 0);
export async function save(row: { a: number }, opts?: { force: boolean }) { await db.put(row); }
export function find(id: string) { if (!id) return; return rows.get(id); }`);
    expect(sigs.get("log")).toEqual({ min: 1, max: 2, returnsValue: false });
    expect(sigs.get("sum")).toEqual({ min: 0, max: Number.POSITIVE_INFINITY, returnsValue: null });
    expect(sigs.get("save")).toEqual({ min: 1, max: 2, returnsValue: false });
    expect(sigs.get("find")?.returnsValue).toBe(true);
  });

  it("leaves overloads and parameter types with commas and arrows readable or alone", () => {
    const sigs = exportedFunctions(`export function pick(a: string): string;
export function pick(a: number): number;
export function pick(a: unknown) { return a; }
export function on(name: string, cb: (a: number, b: string) => void, opts: Record<string, { x: number, y: number }> = {}): () => void { return () => {}; }`);
    expect(sigs.has("pick")).toBe(false);
    expect(sigs.get("on")).toEqual({ min: 2, max: 3, returnsValue: true });
  });

  it("tells a call whose result is used from a call made as a statement", () => {
    expect(callsOf(`const a = f(1); if (!f(2)) x(); f(3); await f(4); g(f(5)); items.forEach(() => f(6)); return f(7); case 1: f(8);`, "f").map((c) => c.valueUsed))
      .toEqual([true, true, false, false, true, false, false, false]);
    expect(callsOf(`obj.f(1); function f(a) {} f(...args);`, "f")).toEqual([{ args: null, valueUsed: false }]);
  });
});

describe("call mismatches between two files", () => {
  it("reports a used result of a function that returns nothing", () => {
    expect(callMismatches({ file: "src/app.ts", importer: APP_MISMATCH, spec: "./bookings.ts", targetFile: "src/bookings.ts", target: BOOKINGS }))
      .toEqual(["src/app.ts uses the result of deleteBooking() from src/bookings.ts, but deleteBooking returns nothing."]);
  });

  it("finds nothing when the calls fit, through an alias too", () => {
    expect(callMismatches({ file: "src/app.ts", importer: APP_FITS, spec: "./bookings.ts", targetFile: "src/bookings.ts", target: BOOKINGS })).toEqual([]);
  });

  it("reports a wrong argument count between TypeScript files, not JavaScript ones", () => {
    const importer = `import { createBooking } from "./bookings.ts";\ncreateBooking(input);\n`;
    expect(callMismatches({ file: "src/app.ts", importer, spec: "./bookings.ts", targetFile: "src/bookings.ts", target: BOOKINGS }))
      .toEqual(["src/app.ts calls createBooking() from src/bookings.ts with 1 argument; it takes 2 to 3."]);
    expect(callMismatches({ file: "src/app.js", importer, spec: "./bookings.ts", targetFile: "src/bookings.ts", target: BOOKINGS })).toEqual([]);
  });

  it("ignores brackets inside strings and comments", () => {
    const importer = `import { deleteBooking } from "./bookings.ts";\n// const x = deleteBooking(a, b)\nlog("deleteBooking( )"); deleteBooking(db, ")");\n`;
    expect(callMismatches({ file: "src/app.ts", importer, spec: "./bookings.ts", targetFile: "src/bookings.ts", target: BOOKINGS })).toEqual([]);
  });
});

describe("the integration check sends a call mismatch to the task that wrote the caller", () => {
  it("fails with the importing file's task as owner", () => {
    const files = new Map([["src/app.ts", APP_MISMATCH], ["src/bookings.ts", BOOKINGS]]);
    const result = integrationCheck({ files: [...files.keys()], read: (p) => files.get(p) ?? null, written: new Map([["src/app.ts", "t3"], ["src/bookings.ts", "t2"]]) });
    expect(result.state).toBe("failed");
    expect(result.problems).toEqual([expect.objectContaining({ file: "src/app.ts", target: "src/bookings.ts", owner: "t3", text: expect.stringMatching(/deleteBooking returns nothing/) })]);
  });

  it("passes when the calls fit", () => {
    const files = new Map([["src/app.ts", APP_FITS], ["src/bookings.ts", BOOKINGS]]);
    expect(integrationCheck({ files: [...files.keys()], read: (p) => files.get(p) ?? null, written: new Map([["src/app.ts", "t3"], ["src/bookings.ts", "t2"]]) }).state).toBe("passed");
  });
});
