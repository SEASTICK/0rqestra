# Orqestra 0.2.7

## New

- **One instruction, autonomous work.** Plans start on their own by default. The Manager splits the work, agents
  work in parallel and review each other, and a part that fails review is fixed and reviewed again. If something
  still fails, Orqestra re-plans just that part, at most twice, within the same budget. A run is never reported as
  done when a part did not pass.
- **Pause and Stop.** Pause lets running requests finish and starts nothing new until you resume. Stop ends the work.
- **GitHub, safely.** Orqestra can create a private repository from the chat after you click, works on a branch in its
  own worktree, and opens a pull request only at the level you allowed for that repository. Agents never get your
  GitHub keys, never push to main, never force-push and never merge or release.
- **Visual answers in the chat.** Ask for a 3D surface or a graph with sliders and it is drawn right in the chat, and
  it never gets file, command or browser access.

## Improved

- **Allow / Deny is enforced by the app itself.** Running commands or using Chrome needs your Allow for that one
  request. The app's main process keeps the answer, refuses anything that was not allowed, and stops the work if you
  take it back.
- **A calmer header.** It shows just the chat's name and Environment; the duplicate workspace button is gone.
- **AI models.** Kimi, Llama and Mistral have their own families and logos. Nemotron is no longer offered (old replies
  keep its name). The Cohere trial runs only when an approved test account picks it: Auto, fallbacks and teams never
  choose it.

## Good to know

- Your chats, projects, settings and sign-ins stay where they are. Orqestra Dev and Orqestra keep separate data,
  backends and update channels.
- Allow answers are kept only while the app runs: after a restart it asks again.
