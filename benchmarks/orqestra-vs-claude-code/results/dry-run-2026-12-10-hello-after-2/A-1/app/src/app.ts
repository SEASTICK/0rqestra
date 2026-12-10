import express from "express";
import type { Express, Request, Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_NAME_LENGTH = 50;

export type GreetResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

/** Builds the greeting for an optional name. */
export function greet(name: unknown): GreetResult {
  if (Array.isArray(name)) name = name[0];
  if (name === undefined || name === null) return { ok: true, message: "hello" };
  if (typeof name !== "string") return { ok: false, error: "name must be a string" };
  if (name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `name must be at most ${MAX_NAME_LENGTH} characters` };
  }
  const trimmed = name.trim();
  return { ok: true, message: trimmed === "" ? "hello" : `hello ${trimmed}` };
}

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

export function createApp(): Express {
  const app = express();

  app.get("/api/hello", (req: Request, res: Response) => {
    const result = greet(req.query.name);
    if (result.ok) {
      res.status(200).json({ message: result.message });
    } else {
      res.status(400).json({ error: result.error });
    }
  });

  app.use(express.static(publicDir));

  return app;
}
