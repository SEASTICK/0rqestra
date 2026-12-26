// The lobby game over HTTP: actions are POSTs, and what a player sees comes as one long response of JSON lines. Both pass
// any proxy that passes HTTP. Listens on PORT (Orqestra hosting sets it) and serves only the files in public/.
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GameError, createRooms } from "./rooms.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGES = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"] };

export function createServer({ scoresFile = process.env.SCORES_FILE, ...options } = {}) {
  let board = [];
  try {
    if (scoresFile) board = JSON.parse(readFileSync(scoresFile, "utf8"));
  } catch {
    // No scores yet.
  }
  const save = (scores) => { if (scoresFile) writeFileSync(scoresFile, JSON.stringify(scores)); };
  const rooms = createRooms({ board: Array.isArray(board) ? board : [], save, ...options });
  const send = (res, status, body) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  const token = (req) => String(req.headers.authorization ?? "").replace(/^Bearer /, "");

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://game");
    try {
      const page = req.method === "GET" && PAGES[url.pathname];
      if (page) return res.writeHead(200, { "content-type": `${page[1]}; charset=utf-8` }).end(readFileSync(path.join(HERE, "public", page[0])));
      if (req.method === "GET" && url.pathname === "/api/events") {
        rooms.view(token(req)); // refused before the answer starts
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
        const write = (state) => res.write(`${JSON.stringify(state)}\n`);
        const stop = rooms.connect(token(req), write);
        const beat = setInterval(() => res.write("\n"), 15_000);
        return void res.on("close", () => { clearInterval(beat); stop(); });
      }
      if (req.method !== "POST" || (url.pathname !== "/api/join" && url.pathname !== "/api/act")) return send(res, 404, { error: "Not found." });
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return send(res, 413, { error: "Too much." });
      }
      const data = JSON.parse(body || "{}") ?? {};
      if (url.pathname === "/api/join") return send(res, 200, rooms.join(data.name));
      rooms.act(token(req), data);
      return send(res, 200, {});
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error instanceof GameError) return send(res, error.message === "Join again." ? 401 : 409, { error: error.message });
      return send(res, 400, { error: "Bad request." });
    }
  });
  const sweeper = setInterval(rooms.sweep, 5000);
  sweeper.unref();
  server.on("close", () => clearInterval(sweeper));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer().listen(Number(process.env.PORT) || 3000, "0.0.0.0", () => console.log("Lobby game is listening."));
}
