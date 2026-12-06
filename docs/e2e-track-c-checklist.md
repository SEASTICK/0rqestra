# Track C checklist: the AI engine on a larger project (Philip and Edwin, Dev)

About 30 to 45 minutes. Both on Orqestra Dev, the same build (same version number in Settings → About), signed in
with your own accounts and your own Claude Code / Codex subscriptions. Nothing here changes a database or costs
anything beyond your subscriptions. Write down what you see; a screenshot is enough for each step.

## Before you start (5 minutes)

- [ ] Both: Settings → About shows the same version.
- [ ] Philip creates a shared project "Bokning" (or reuses one) and invites Edwin; Edwin accepts.
- [ ] Both see each other as Online in Access, and the group chat works both ways (one message each).

## 1. The project (Philip types, Edwin watches)

Philip writes in the project chat, as one message:

> Build a small booking web app: a REST API (Python, FastAPI or Flask), a SQLite database, a simple front end,
> tests with pytest, and a README with how to run it. Use the team.

- [ ] The reply details show which Lead was chosen, and why (open the details under the first answer).
- [ ] The plan card lists several tasks with different agents or models.

## 2. While it runs (both computers at the same time)

- [ ] Several agents are working at the same time (the activity view shows more than one running at once).
- [ ] The project tree shows real delegations: at least one sub-agent under an agent, with its own task text.
- [ ] Edwin's computer shows the same agents, the same tree and the same running/finished states as Philip's,
      within a few seconds.
- [ ] Animations only move when something actually happens (a task starts, finishes, or is handed over); nothing
      animates while the run is idle or after it has finished.
- [ ] An independent reviewer runs at the end and either approves or sends work back with a reason.
- [ ] Contributors on the finished products name the agents and the person who started the run.

## 3. Visual answers (Edwin types)

Edwin writes in the same chat:

> Show the number of bookings per weekday as an interactive chart, a 3D surface of z = sin(x)·cos(y), and the
> formula for the standard deviation.

- [ ] The chart shows values on hover.
- [ ] The 3D surface can be rotated and zoomed with the mouse.
- [ ] The formula is typeset (not raw LaTeX).
- [ ] Philip sees the same three on his computer.

## 4. Afterwards

- [ ] The files are in both computers' project folders (Files tab), with the same content.
- [ ] Run the project's tests in its folder: `python -m pytest`. Note the result, pass or fail.
- [ ] Note anything that looked wrong, with the time it happened. The run logs are read afterwards.

Send the notes and screenshots in the project chat or to Claude; nothing else is needed from you.
