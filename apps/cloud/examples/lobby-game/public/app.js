/* global document */
// The player's side. It keeps one token in this browser profile, so two windows with separate profiles are two players.
const $ = (id) => document.getElementById(id);
const item = (text) => Object.assign(document.createElement("li"), { textContent: text });
let token = localStorage.getItem("player");

async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = await res.json();
  if (!res.ok) $("status").textContent = answer.error;
  return answer;
}
const act = (type, more) => post("api/act", { type, ...more });

function draw(s) {
  $("status").textContent = s.lobby?.winner ? `${s.lobby.winner} won the round.` : `You are ${s.you.name}.`;
  $("hall").hidden = Boolean(s.lobby);
  $("room").hidden = !s.lobby;
  $("board").replaceChildren(...s.leaderboard.map((r) => item(`${r.name}: ${r.wins}`)));
  $("lobbies").replaceChildren(...s.lobbies.map((l) => {
    const li = item(`${l.name} (${l.players}/${l.seats}${l.playing ? ", playing" : ""}) `);
    li.append(Object.assign(document.createElement("button"), { textContent: "Join", onclick: () => act("enter", { lobby: l.id }) }));
    return li;
  }));
  if (!s.lobby) return;
  $("title").textContent = s.lobby.name;
  $("players").replaceChildren(...s.lobby.players.map((p) => item(`${p.name}: ${p.points}${p.connected ? "" : " (reconnecting)"}`)));
  $("chat").replaceChildren(...s.lobby.chat.map((m) => item(`${m.from}: ${m.text}`)));
  [...$("grid").children].forEach((b, i) => b.classList.toggle("lit", s.lobby.target === i));
}

// Reads what the server sends until the connection is lost, then comes back with the same token.
async function listen() {
  for (;;) {
    try {
      const res = await fetch("api/events", { headers: { authorization: `Bearer ${token}` } });
      if (res.status === 401) return askName();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        const lines = (buffer += part.value).split("\n");
        buffer = lines.pop();
        for (const line of lines) if (line) draw(JSON.parse(line));
      }
    } catch {
      // Lost: try again below.
    }
    $("status").textContent = "Reconnecting…";
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function askName() {
  $("status").textContent = "Choose a name.";
  $("hello").hidden = false;
}

$("hello").onsubmit = async (e) => {
  e.preventDefault();
  const joined = await post("api/join", { name: $("name").value });
  if (!joined.token) return;
  token = joined.token;
  localStorage.setItem("player", token);
  $("hello").hidden = true;
  void listen();
};
$("talk").onsubmit = (e) => { e.preventDefault(); void act("say", { text: $("say").value }); $("say").value = ""; };
for (const id of ["match", "create", "start", "leave"]) $(id).onclick = () => act(id);
for (let i = 0; i < 25; i++) $("grid").append(Object.assign(document.createElement("button"), { type: "button", ariaLabel: `Square ${i + 1}`, onclick: () => act("play", { square: i }) }));
if (token) void listen();
else askName();
