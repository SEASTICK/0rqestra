// Players, lobbies, matchmaking and a leaderboard for a small multiplayer game. No network and no dependencies: server.mjs
// puts it on HTTP. The server owns all game state and every score; a client only says what it did.
//
// The game in it is deliberately tiny (be first to hit the lit square). Replace `start` and `play` with your own rules.
import { randomBytes, randomInt } from "node:crypto";

const LIMITS = { players: 200, lobbies: 50, seats: 8, awayMs: 30_000, idleMs: 30 * 60_000, scores: 10 };
export const SQUARES = 25;
export const WIN = 5;

// eslint-disable-next-line no-control-regex
const clean = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "");

export class GameError extends Error {}
const no = (why) => { throw new GameError(why); };

export function createRooms({ now = Date.now, pick = () => randomInt(SQUARES), board = [], save = () => {}, limits = {} } = {}) {
  const max = { ...LIMITS, ...limits };
  const players = new Map(); // token -> player
  const lobbies = new Map(); // id -> lobby
  let scores = board.filter((r) => r && typeof r.name === "string" && Number.isInteger(r.wins)).slice(0, 1000);

  const byToken = (token) => players.get(token) ?? no("Join again.");
  const lobbyOf = (p) => (p.lobby ? lobbies.get(p.lobby) : null);
  const members = (l) => [...players.values()].filter((p) => p.lobby === l.id);
  const list = () => [...lobbies.values()].map((l) => ({ id: l.id, name: l.name, players: members(l).length, seats: l.seats, playing: l.target !== null }));
  const top = () => [...scores].sort((a, b) => b.wins - a.wins).slice(0, max.scores).map(({ name, wins }) => ({ name, wins }));

  // What one player may see: their own lobby in full, everyone else's only as a line in the list.
  const view = (p) => {
    const l = lobbyOf(p);
    return {
      you: { id: p.id, name: p.name },
      lobbies: list(),
      leaderboard: top(),
      lobby: l && { id: l.id, name: l.name, target: l.target, winner: l.winner, chat: l.chat, players: members(l).map((m) => ({ id: m.id, name: m.name, points: m.points, connected: m.send !== null })) },
    };
  };
  const publish = () => { for (const p of players.values()) p.send?.(view(p)); };

  const leaveLobby = (p) => {
    const l = lobbyOf(p);
    p.lobby = null;
    p.points = 0;
    if (!l) return;
    if (members(l).length === 0) lobbies.delete(l.id);
    else if (members(l).length < 2) l.target = null;
  };
  const enter = (p, l) => {
    if (p.lobby === l.id) return;
    if (members(l).length >= l.seats) no("That lobby is full.");
    leaveLobby(p);
    p.lobby = l.id;
  };
  const makeLobby = (p, name, seats) => {
    if (lobbies.size >= max.lobbies) no("There are too many lobbies right now.");
    const l = { id: randomBytes(6).toString("hex"), name: clean(name, 30) || `${p.name}'s lobby`, seats: Math.min(Math.max(Number.isInteger(seats) ? seats : 4, 2), max.seats), target: null, winner: null, chat: [] };
    lobbies.set(l.id, l);
    enter(p, l);
  };

  const actions = {
    create: (p, a) => makeLobby(p, a.name, a.seats),
    enter: (p, a) => enter(p, lobbies.get(a.lobby) ?? no("That lobby is gone.")),
    // Matchmaking: the fullest lobby that is waiting and has room, else a new one.
    match: (p) => {
      if (p.lobby) return;
      const open = [...lobbies.values()].filter((l) => l.target === null && members(l).length < l.seats).sort((a, b) => members(b).length - members(a).length)[0];
      if (open) enter(p, open);
      else makeLobby(p);
    },
    leave: (p) => leaveLobby(p),
    say: (p, a) => {
      const l = lobbyOf(p) ?? no("You are not in a lobby.");
      const text = clean(a.text, 200);
      if (text) l.chat = [...l.chat, { from: p.name, text }].slice(-30);
    },
    start: (p) => {
      const l = lobbyOf(p) ?? no("You are not in a lobby.");
      if (members(l).length < 2) no("A round needs two players.");
      if (l.target !== null) return;
      for (const m of members(l)) m.points = 0;
      l.winner = null;
      l.target = pick();
    },
    // The only way to score: hit the square that the server lit. A score sent by the client is never read.
    play: (p, a) => {
      const l = lobbyOf(p) ?? no("You are not in a lobby.");
      if (l.target === null || a.square !== l.target) return;
      p.points++;
      if (p.points < WIN) return void (l.target = pick());
      l.target = null;
      l.winner = p.name;
      const row = scores.find((r) => r.key === p.key);
      if (row) { row.wins++; row.name = p.name; }
      else scores.push({ key: p.key, name: p.name, wins: 1 });
      save(scores);
    },
  };

  // Drops those who have been away too long; their seat was held until now so a lost connection could come back to it.
  const sweep = () => {
    let changed = false;
    for (const [token, p] of players) {
      if (p.send !== null) continue;
      const away = now() - p.seen;
      if (p.lobby && away > max.awayMs) { leaveLobby(p); changed = true; }
      if (away > max.idleMs) players.delete(token);
    }
    if (changed) publish();
  };

  return {
    // A new player. The token is theirs to keep (one per browser profile) and brings them back after a lost connection.
    join(name) {
      sweep();
      if (players.size >= max.players) no("The game is full.");
      const token = randomBytes(24).toString("base64url");
      const p = { id: randomBytes(6).toString("hex"), key: randomBytes(12).toString("hex"), name: clean(name, 20) || "Player", lobby: null, points: 0, send: null, seen: now() };
      players.set(token, p);
      return { token, id: p.id };
    },
    // Starts sending this player what they may see. Returns how to stop (the connection was lost).
    connect(token, send) {
      const p = byToken(token);
      p.send = send;
      p.seen = now();
      publish();
      return () => {
        if (p.send !== send) return;
        p.send = null;
        p.seen = now();
        publish();
      };
    },
    act(token, action) {
      const p = byToken(token);
      p.seen = now();
      const type = action && typeof action.type === "string" && Object.hasOwn(actions, action.type) ? action.type : no("Unknown action.");
      actions[type](p, action);
      publish();
    },
    view: (token) => view(byToken(token)),
    sweep,
  };
}
