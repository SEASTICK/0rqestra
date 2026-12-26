// The lobby game example (apps/cloud/examples/lobby-game), played by independent clients over real HTTP.
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectHosting } from "./detect";
// @ts-expect-error: a plain JavaScript example, shipped to projects as it is.
import { createServer } from "../../examples/lobby-game/server.mjs";

const HERE = path.resolve("apps/cloud/examples/lobby-game");
interface State { you: { id: string; name: string }; lobbies: { id: string }[]; leaderboard: { name: string; wins: number }[]; lobby: null | { target: number | null; winner: string | null; chat: { from: string; text: string }[]; players: { name: string; points: number; connected: boolean }[] } }

const stop: (() => void)[] = [];
afterEach(() => { for (const f of stop.splice(0).reverse()) f(); });

async function game(options: Record<string, unknown> = {}) {
  const server = createServer({ scoresFile: undefined, pick: () => 7, ...options }) as import("node:http").Server;
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stop.push(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// One client: its own token and its own stream, as a browser profile of its own would have.
async function client(url: string, name: string, token?: string) {
  token ??= ((await (await fetch(`${url}/api/join`, { method: "POST", body: JSON.stringify({ name }) })).json()) as { token: string }).token;
  const headers = { authorization: `Bearer ${token}` };
  const gone = new AbortController();
  const res = await fetch(`${url}/api/events`, { headers, signal: gone.signal });
  let state = null as unknown as State;
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body!) {
      const lines = (buffer + decoder.decode(chunk as Uint8Array, { stream: true })).split("\n");
      buffer = lines.pop()!;
      for (const line of lines) if (line) state = JSON.parse(line) as State;
    }
  })().catch(() => undefined);
  stop.push(() => gone.abort());
  const act = async (type: string, more: object = {}) => (await fetch(`${url}/api/act`, { method: "POST", headers, body: JSON.stringify({ type, ...more }) })).status;
  return { token, act, lost: () => gone.abort(), get state() { return state; } };
}
const until = (read: () => unknown, value: unknown) => expect.poll(read).toEqual(value);

describe("the lobby game example", () => {
  it("is detected by hosting as a server to run, not as files to hand out", () => {
    const files = readdirSync(HERE);
    expect(detectHosting({ packageJson: JSON.parse(readFileSync(path.join(HERE, "package.json"), "utf8")), files })).toMatchObject({ framework: "node", start: ["npm", "run", "start"], staticDir: null });
  });

  it("matches two clients, shares the state and messages, and records only what the server saw", async () => {
    const url = await game();
    const [ann, bo, eve] = [await client(url, "Ann"), await client(url, "Bo"), await client(url, "Eve")];
    expect([await ann.act("match"), await bo.act("match")]).toEqual([200, 200]);
    await until(() => bo.state.lobby?.players.map((p) => p.name), ["Ann", "Bo"]);
    await ann.act("say", { text: "hi" });
    await until(() => bo.state.lobby?.chat, [{ from: "Ann", text: "hi" }]);
    // Someone outside the lobby sees that it exists, and nothing inside it.
    await until(() => [eve.state.lobbies.length, eve.state.lobby], [1, null]);
    await ann.act("start");
    // A wrong square and a claimed score change nothing.
    await bo.act("play", { square: 3, points: 100 });
    for (let i = 0; i < 5; i++) await ann.act("play", { square: 7 });
    await until(() => [bo.state.lobby?.winner, bo.state.lobby?.target, bo.state.lobby?.players.map((p) => p.points)], ["Ann", null, [5, 0]]);
    await until(() => eve.state.leaderboard, [{ name: "Ann", wins: 1 }]);
    expect(await eve.act("play", { square: 7 })).toBe(409);
    expect((await fetch(`${url}/api/act`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`${url}/../rooms.mjs`)).status).toBe(404);
  });

  it("holds the seat of a lost connection, takes the same player back, and frees it after the wait", async () => {
    let time = 1000;
    const url = await game({ now: () => time });
    const ann = await client(url, "Ann");
    let bo = await client(url, "Bo");
    await ann.act("create", { name: "Room", seats: 2 });
    await bo.act("match");
    bo.lost();
    await until(() => ann.state.lobby?.players.map((p) => p.connected), [true, false]);
    bo = await client(url, "Bo", bo.token);
    await until(() => ann.state.lobby?.players.map((p) => p.connected), [true, true]);
    bo.lost();
    await until(() => ann.state.lobby?.players.length, 2);
    await until(() => ann.state.lobby?.players[1]?.connected, false);
    time += 31_000;
    const cy = await client(url, "Cy"); // joining also clears out those who stayed away
    await until(() => ann.state.lobby?.players.length, 1);
    expect(await cy.act("match")).toBe(200);
    await until(() => ann.state.lobby?.players.map((p) => p.name), ["Ann", "Cy"]);
  });
});
