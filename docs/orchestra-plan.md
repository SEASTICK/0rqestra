# Plan: explaining better, showing who did the work, and the orchestra view

This plan covers three requests from Philip that belong together. Each one is built on what exists today, not as a
parallel system:

- Orqestra should choose the best way to explain something, not only the right model.
- Every reply should show which models made it.
- Projects should show the models working together live.

Rules that apply to all three:

- Only real data: every number comes from a real call.
- No new paid services.
- Nothing a model writes is ever run as code.

## What exists today

| Area | Today | Gap |
|---|---|---|
| Math | KaTeX in chat, agent answers, document preview and PDF. `MATH_FORMAT` goes to every model. | Done (PR 56). |
| Figures and graphs | Markdown only. The CSP allows `data:` images, nothing external, and no `eval`. | No way to show a figure, a graph or something interactive. |
| Reply label | Before step 1: "Orqestra AI" under a reply opened `routeInfo`, only for Auto. | Done in step 1: model, level and logo in the label, and a panel with sections. |
| Team usage | `usageEntries`: one entry per real call, with agent, role, tool, model, kind (worker, review, follow-up), tokens and timing. | No reasoning level or cost per call. Escalations are not recorded as such. The planning call is kept separately. |
| AI view | `tree-ai.mjs`: a Manager row, an AI row (one box per tool) and a job row. Arms come from real `run.outputs`. | One fixed tree, a box per tool rather than per model, and no per-model facts. |

## 1. Transparency under every reply

**The label** under a reply names the model and level with the provider's logo, for example "GPT-6.2 Sol · Medium".
When more than one model contributed, it reads "Orqestra AI · 3 models · 4 agents".

**The panel** opens from that label. It is the existing `routeInfo` panel, grown into sections:

- **Assessed the complexity:** the quick check's model, its level, cost, tokens and time.
- **Wrote the answer:** each model that wrote, with its level, the reason it was chosen, tokens, cost and time.
- **Reviewed:** reviewers in a team run, and whether an independent quality review happened (yes or no, taken from
  the run).
- **Changes along the way:** a switch to another AI after a limit or error, and escalations to a stronger model.
- **Total:** cost, tokens and time.

**Data**, all from real calls (built in step 1):

- Chat:
  - The `route` event carries the quick check's model, level, tokens, cost and time (`route.check`).
  - Every call the reply made (`ReplyCall`: purpose answer, detail or plan; provider, model, level, tokens, cost,
    time, outcome) rides on the reply's last event (`completed`, `failed` or `cancelled`). The window stops listening
    after that event, so nothing is sent after it.
  - `levels` says whether the model offers reasoning levels at all. With levels and no level sent, the label reads
    "Default level"; a model without levels shows none.
  - A model the person chose also gets a route ("You chose this model").
- Team runs:
  - `UsageEntry` gets `effort` and `costMicros` (charged; only Orqestra AI reports it).
  - The planning call (`run.planning`) adds its tool, model, level and time.
  - `chatFacts(message)` and `runFacts(run)` in `reply-facts.mjs` build both the label and the panel, so chat and
    projects look the same.
- Not yet: an explicit `escalatedFrom` on a team call. Today a task whose next attempt ran on another agent or model
  shows as a change ("attempt 2 moved from … to …"), read from the real entries.

**Unknown values:**

- A tool that does not report cost shows "Not reported", never an estimate.
- For CLI tools in Dev on a subscription, cost reads "Included in your plan".

## Dynamic lead: Orqestra conducts, the models take turns leading

**Principle.** No model is the permanent Manager or Lead, and none is placed above the others for good. Orqestra
itself is the conductor: it owns the project's shared state (requirements, history, decisions, files, budget and
permissions) and decides which model leads. The models are interchangeable resources whose roles change with the
work. In short: central coordination, decentralised intelligence.

**Who decides what:**

| Decision | Decided by |
|---|---|
| Which model is used | Orqestra's router |
| How the project is split up | The Lead for now |
| How a subtask is solved | The agent responsible for it |
| Whether a result is correct | Independent reviewers and verifiable tests |
| Whether a stronger model is needed | Orqestra's router |
| How results are put together | The Lead for now |
| Budget and permissions | Orqestra and the person |

**How it works today** (`main/lead.ts`, built on the existing Manager, router and agents, not a parallel system):

- The Manager in the tree is the role the Lead plays. When the Manager is set to Auto in a project with a team,
  Orqestra chooses the Lead for every message with `chooseLead`.
  - It uses the same router and candidates as Auto: every model of every connected AI.
  - Leading needs at least the quality ordinary work needs (`LEAD_QUALITY`), so every available model can lead, but
    only when it suits the work.
- **Continuity.** The current Lead is kept while it is still expected to do the work well. It is handed over only:
  - when another model is clearly stronger at the work (`SWITCH_MARGIN`, 0.3 on the router's 1–5 scale, compared
    at the models' medium level);
  - when the Lead is not expected to be enough for the work;
  - when the Lead is no longer available (removed, or its limit is used up).
  - A change of reasoning level is not a handover.
- **Orqestra owns the state.**
  - The window keeps the Lead and a short log of handovers in the project (`project.lead`, `project.leadLog`).
  - Every call gets the project's state from Orqestra, never from a model's memory: the chat history, the team runs'
    decisions and files, memory, team, budget scope and the coordinator-only role. A handover therefore loses
    nothing; `lead.test.ts` checks this.
- **What the person sees:**
  - The reply's details say why the Lead leads, or that it took over and why.
  - The Manager's card in the tree shows "Lead now: …".
  - In the network view (step 2), Orqestra is in the middle with every available model around it. The Lead is
    marked, and a handover shows as a line from the previous Lead to the new one.
- **The person decides otherwise.** A Manager set to a fixed model, or a Planner with its own model, is the person's
  choice and is kept. Without a team, Auto picks per message as before.
- **Not yet:**
  - Workers and reviewers in a team run are chosen per task by the router (`team/routing.ts`); the Lead does not
    choose their models.
  - A fixed Planner in the tree still plans on its own model; a Planner on Auto that follows the Lead is a possible
    next step.

## 2. The right way to explain

**Answer forms** are fenced blocks in the answer, declarative and never run as code:

| Block | What it shows | How it is drawn |
|---|---|---|
| LaTeX (exists) | Formulas, derivations, matrices | KaTeX |
| ` ```figure ` (SVG) | Simple teaching figures: bolted joint and play, force arrows, beams, triangles, supply and demand | Cleaned to a whitelist of shapes and attributes (no script, links, `foreignObject`, `style url()` or events), then shown as `<img src="data:image/svg+xml">`. An image cannot run scripts or load anything, which gives two layers of protection. |
| ` ```plot ` (JSON) | Graphs of functions, with sliders for parameters | Our own expression parser (no `eval`) and an SVG renderer |
| ` ```chart ` (JSON) | Bar, line and scatter charts from data | Our own SVG renderer, colors from the theme |
| ` ```plot3d ` (JSON) | Surfaces z = f(x, y), rotatable, with sliders | Our own canvas renderer with projection and mouse drag. No external library. |

**Choosing the form** follows the priority order: correct content, clear structure, rendered math, visual
explanation, then interactivity when the model supports it.

- A shared instruction, `VISUAL_FORMAT`, sits next to `MATH_FORMAT`. It gives the formats and when each one helps,
  for example "a figure only when it makes the idea clearer, never as decoration". The same prompts that get
  `MATH_FORMAT` get it, except raw JSON prompts.
- The router gets a `visual` signal from the task text: geometry, mechanics, a graph, a function, data, 3D. It is a
  general assessment, not hard-coded topic words.
  - The signal raises the minimum model quality for figures, because a weak model draws inaccurate figures.
  - It shows in the panel as "Presentation: text + figure".
- **Per-model capabilities** (`model-profiles.ts`) gain `visual: none | figures | interactive`.
  - Models that cannot write accurate SVG or JSON get only the text and math parts of the instruction.
  - That is decided per model from real tests, not guessed.

**Provider-specific features** use what the provider really offers. Today, no connected model returns ready-made
interactive objects through Orqestra's channels:

- The gateway and the CLI tools return text.
- Gemini through Antigravity CLI writes text and files.

So interactivity is drawn by Orqestra, and every model that is good enough can use it. When a provider later returns a
native object (for example an image from an image model), an adapter will translate it into the same block types, so
the interface stays the same. No new paid image service without Philip's approval.

**Fallbacks:**

- A block that cannot be read or drawn shows its caption and a short notice ("The figure could not be drawn"),
  never raw JSON or SVG.
- A chart also shows its data as a table.
- While streaming, an unclosed block shows a quiet placeholder ("Drawing figure…").
- In the PDF:
  - figures and charts become static SVG;
  - a 3D surface or slider becomes a still image at the default values, with a line saying the interactive view is
    in the app.
- Copying text keeps the blocks as text.

## 3. The orchestra view

**Information architecture.** The project pane gets three views of the same run data. Switching only changes the
picture:

1. **Row:** the models as cards on one row, then the jobs. A good overview while nothing is running.
2. **Live network** (default for runs with more than one model, or more than one AI): models as nodes in a circle with
   the Manager in the center.
   - Lines between models show work being handed over: an assignment, a review, a handoff.
   - The line glows while that handover is live.
   - Active models get a soft pulse.
3. **Classic tree:** today's editable tree, unchanged.

**A node** is a model, not a tool: "Claude Sonnet 5.5", "GPT-6.2 Sol", or "Claude Code" when the tool does not name
its model. It has the provider's logo and the roles it has in the run (Manager, Writer, Reviewer, Researcher, Coder,
Math). It shows only models that can work or have worked; a provider is shown only if it is connected.

**Clicking a node** opens the details:

- the model's role or roles;
- the agents that ran on it;
- status (idle, working, reviewing, waiting, done, failed);
- tokens, cost and response time, from `usageEntries`;
- what it did last: the latest task title and kind, from `run.outputs`.

**Data and events:**

- `orchestraModel(graph, run, tools)` is a pure function, like `aiActivity`, built from:
  - `run.tasks`;
  - `run.outputs`, for who is working and on what;
  - `usageEntries`, with the new effort and cost fields;
  - `run.planning`.
- An edge is a real event: the Manager assigning a task, a review between an author and a reviewer, a handoff from a
  dependency's author to the next task's agent.
- Nothing animates unless the run is running.

**Design:**

- Calm surfaces, the providers' colors as thin accents, a soft glow along active lines.
- `prefers-reduced-motion` turns the animation off.
- It works in light and dark themes.
- SVG for the lines and HTML for the cards, so it stays sharp at any zoom.

## Steps

| Step | Content | PR |
|---|---|---|
| 1 | Transparency: data in the route, attempts and `UsageEntry`; `replyFacts`; label with logo; panel with sections. In chat and team runs, for Dev and Commercial. | 1 |
| 2 | Orchestra view v1: `orchestraModel`, row and network views next to the classic tree, the detail panel, animation driven by real events. | 2 |
| 3 | Answer forms: `figure` and `chart` (renderer, cleaning, fallbacks, PDF), `VISUAL_FORMAT`, real tests on all five models. | 3 |
| 4 | Interactive: `plot` with sliders, `plot3d`; the `visual` capability per model and the router's `visual` signal, set from real tests. | 4 |

Every step comes with unit tests, a visual check in the built app (light and dark), and a real test with the
models, paid from credits within the existing caps.
