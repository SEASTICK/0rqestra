import express from "express";
import type { Express } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGreeting } from "./greeting.ts";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

export function createApp(): Express {
  const app = express();

  app.get("/api/hello", (req, res) => {
    const result = buildGreeting(req.query.name);
    if (result.ok) {
      res.status(200).json({ message: result.message });
    } else {
      res.status(400).json({ error: result.error });
    }
  });

  app.use(express.static(publicDir));

  return app;
}
