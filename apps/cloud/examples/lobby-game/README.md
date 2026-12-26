# Lobby game example

A starting point for a multiplayer project: player identities, lobbies, matchmaking, messages, shared state, reconnect and a
leaderboard. `rooms.mjs` holds the rules and owns every score; `server.mjs` puts it on HTTP; `public/` is the page. No
dependencies. Copy the folder into a project and replace the game in `rooms.mjs`.

    node server.mjs            # http://localhost:3000
    SCORES_FILE=scores.json node server.mjs

Limits, on purpose: everything but the scores is in memory, so a restart empties the lobbies. The scores file lives beside
the running application, and a new deploy on Orqestra hosting starts without it. A player is a browser profile, not an
account.
