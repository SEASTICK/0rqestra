# What's new in Orqestra

## New

- **One instruction, autonomous work.** Plans start on their own. Agents work in parallel and review each other; a
  part that fails review is fixed and reviewed again. If it still fails, Orqestra re-plans just that part, at most
  twice, within the same budget. A run is never reported as done when a part did not pass.
- **Pause and Stop.** Pause starts nothing new until you resume. Stop ends the work.
- **GitHub, safely.** Orqestra can create a private repository after you click, works on its own branch, and opens a
  pull request only at the level you allowed. Agents never get your keys, push to main, force-push, merge or release.
- **Visual answers in the chat.** Ask for a 3D surface or a graph with sliders and it is drawn in the chat, without
  file, command or browser access.

## Improved

- **Allow / Deny is enforced by the app itself.** Commands or Chrome need your Allow for that request. The app keeps
  the answer, refuses anything not allowed, and stops the work if you take it back.
- **A calmer header:** just the chat's name and Environment.
- **AI models.** Kimi, Llama and Mistral have their own families and logos. Nemotron is no longer offered. The Cohere
  trial runs only when an approved test account picks it; Auto never chooses it.

## Good to know

- Your chats, projects, settings and sign-ins stay. Orqestra Dev and Orqestra keep separate data, backends and
  updates.
- Allow answers last until the app restarts.
