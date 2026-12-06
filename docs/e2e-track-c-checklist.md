# Track C: the AI engine on a larger project (Philip and Edwin, Orqestra Dev)

About an hour in all, on two computers at the same time (a call is easiest). Both use Orqestra Dev, signed in with
your own accounts and your own Claude Code / Codex subscriptions. Nothing here changes a database or costs anything
beyond your subscriptions. A screenshot of each step is enough; write down the time when something looks wrong.

## Which version: the release build itself

You test exactly the files that will be published, so the test and the release are the same build:

1. Philip starts **Actions → Publish 0rqestra release → Run workflow** on `main`: version blank (it becomes **0.2.2**),
   channel **both**. It builds Orqestra Dev and Orqestra from the same commit (about 20 minutes), then waits for
   approval. Nothing is published before the approval, and the wait lasts at most five hours.
2. When the builds are done, both open the run (the link is in the approval issue "Godkänn v0.2.2 av Orqestra Dev och
   Orqestra") and download, under **Artifacts** at the bottom:
   - Windows: `desktop-windows-x64-stable`, which holds `0rqestra_0.2.2_x64-setup.exe`;
   - Mac: `desktop-macos-universal-stable`.
   Not the files ending in `-commercial`: that is the customer app.
3. Install it over your current Orqestra Dev (your projects and settings are kept). If Windows warns about an unknown
   publisher: **More info → Run anyway**.
4. Both: **Settings → About** shows **0.2.2**.

If the test fails, answer "decline" in the approval issue, and nothing is published. If it passes, Philip approves,
and the same files are published to everyone.

## Before you start (5 minutes)

- [ ] Philip creates a shared project **Bokning** (New project → **0rqestra Cloud**, so the files sync to both) and
      invites Edwin from **Access**; Edwin accepts with **Accept & Join Project**.
- [ ] Both see each other as **Online** in Access, and the group chat works both ways (one message each).
- [ ] Philip turns on **Work directly** and **Run commands** above the chat, so the team can run the tests it writes.

## 1. The project (Philip types, Edwin watches)

Philip writes in the project chat, as one message:

> Build a small booking web app: a REST API (Python, FastAPI or Flask), a SQLite database, a simple front end,
> tests with pytest, and a README with how to run it. Use the team.

- [ ] The reply details show which Lead was chosen, and why (open the details under the first answer).
- [ ] The plan card lists several tasks with different agents or models. Start it.

## 2. While it runs (both computers at the same time)

- [ ] Several agents work at the same time (the activity view shows more than one running at once).
- [ ] The project tree shows real delegations: at least one sub-agent under an agent, with its own task text.
- [ ] Edwin's computer shows the same agents, tree and running/finished states as Philip's, within a few seconds.
- [ ] Animations move only when something happens (a task starts, finishes or is handed over), not while idle.
- [ ] An independent reviewer runs at the end and approves, or sends work back with a reason that is about the code
      (not "the tests were not run": running them is the app's job, and what did not run is shown as not verified).
- [ ] Contributors on the finished products name the agents and the person who started the run.

## 3. Visual answers (Edwin types)

Edwin writes in the same chat:

> Show the number of bookings per weekday as an interactive chart, a 3D surface of z = sin(x)·cos(y), and the
> formula for the standard deviation.

- [ ] The chart shows values on hover.
- [ ] The 3D surface can be rotated and zoomed with the mouse.
- [ ] The formula is typeset (not raw LaTeX).
- [ ] Philip sees the same three on his computer.

## 4. Privacy (2 minutes)

- [ ] Edwin asks something in his own private chat (not in Bokning), for example "what is 2 + 2?".
- [ ] Philip's **Team catch-up** and "Team right now" in Bokning say nothing about Edwin's private question or its
      answer.

## 5. Afterwards

- [ ] The files are in both computers' project folders (Files tab), with the same content.
- [ ] In the project's folder: `python -m pytest`. Note the result, pass or fail.
- [ ] Note anything that looked wrong, with the time it happened. Claude reads the run logs afterwards.

Send the notes and screenshots in the project chat or to Claude. Then Philip approves or declines the release.
