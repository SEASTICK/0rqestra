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
- **Leading and answering are separate roles.** The Lead coordinates and plans; it does not answer every message.
  - Each message goes to the cheapest model that is enough for it, among all the connected AIs' models (the router as
    usual).
  - The Lead answers itself only work at its own level: the message needs at least `LEAD_QUALITY`, judged the same way
    as the Lead decision.
  - When a cheaper model answered and the work turns out to need a plan, the plan goes to the Lead.
  - A simple step never moves the Lead or changes the project's phase. It is recorded as "kept", with that reason.
  - The reply's details show both: why that model answered, and that the Lead stays.
  - The router judges a message that stands on its own ("What is 7 · 8?") by itself. It reads the conversation only
    for a message that leans on it ("continue", "the same for B", "why?"), so a quick question after hard work stays
    quick.
- **The person decides otherwise.** A Manager set to a fixed model, or a Planner with its own model, is the person's
  choice and is kept. Without a team, Auto picks per message as before.
- **Not yet:**
  - Workers and reviewers in a team run are chosen per task by the router (`team/routing.ts`); the Lead does not
    choose their models.
  - A fixed Planner in the tree still plans on its own model; a Planner on Auto that follows the Lead is a possible
    next step.

## 2. The right way to explain

Orqestra builds the intelligence that decides when and how a visual helps, and reuses established libraries and the
providers' official features for the rest. It does not write its own chart, math or 3D engines.

### What the providers offer through their official APIs (checked December 2026)

A feature in a provider's own chat app is not the same as a feature in its API. For example, the Gemini app shows
interactive simulations and 3D models, but the Gemini API does not return such objects.

| Need | OpenAI API | Gemini API | Anthropic API | What Orqestra does |
|---|---|---|---|---|
| Structured output (JSON Schema) | Yes (`json_schema`, strict) | Yes (JSON Schema on all current models) | Yes (`output_config.format`, strict tool use) | Not needed for visuals: each block is validated in the app, with a fallback. Available later for separate visual calls. |
| Image generation and editing | Yes: GPT Image, in the Image API and as a tool in the Responses API. Paid per image or per token. | Yes: Gemini image models ("Nano Banana"). Paid per image. | No | **Not switched on.** It is a new paid use and needs Philip's approval. Google is not connected to the gateway at all, so it would also be a new paid service. |
| Code execution and data analysis | Yes: Code Interpreter (a container per session, paid per session) | Yes: code execution, charts only through matplotlib, returned as images. No extra fee beyond tokens. | Yes: code execution tool, with files back through the Files API (paid per container time) | **Not switched on** (paid, and needs gateway changes). Team runs already have Orqestra's own sandboxed Tool Engine, which can run calculations in the run's folder. |
| Charts and visualizations | Only as images from Code Interpreter | Only as matplotlib images | Only as files from code execution | Models write a small declarative description; Orqestra draws it with established libraries. It works the same for every provider. |
| Interactive objects (sliders, rotatable 3D) | No | No | No | Drawn by Orqestra from the same descriptions. |

Sources: [OpenAI image generation](https://developers.openai.com/api/docs/guides/image-generation),
[OpenAI Code Interpreter](https://developers.openai.com/api/docs/guides/tools-code-interpreter),
[OpenAI pricing](https://developers.openai.com/api/docs/pricing),
[Gemini code execution](https://ai.google.dev/gemini-api/docs/code-execution),
[Gemini structured output](https://ai.google.dev/gemini-api/docs/structured-output),
[Gemini pricing](https://ai.google.dev/pricing),
[Claude code execution tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool),
[Claude structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs).

### Libraries (vendored, pinned, loaded only when a reply needs them)

| Library | Use | Why it is safe in the app |
|---|---|---|
| KaTeX 0.19.1 (exists) | Math | Already in use. |
| Plotly.js 4.3.1, strict build (MIT) | Charts, function graphs with sliders, rotatable 3D surfaces | The strict build is made for a Content Security Policy without `eval`. The only `Function` use is a fallback that is never reached in a browser. |
| math.js 15.3.0 (Apache-2.0) | Reads the formulas in graphs (`a*sin(b*x)`) | Its own parser and evaluator, no `eval`. Orqestra allows only numbers, the variables and parameters it declares, and plain math functions. |
| Mermaid 12.4.1 (MIT) | Flowcharts and process diagrams | `securityLevel: strict`, no HTML labels. The drawing is then shown as an image. |
| DOMPurify 3.5.1 (MPL-2.0 or Apache-2.0) | Cleans SVG teaching figures | The SVG profile with no scripts, links or `foreignObject`. The result is shown as `<img src="data:image/svg+xml">`, which cannot run scripts or load anything. |
| Three.js | Advanced 3D scenes | Not needed yet: Plotly's 3D covers surfaces and point clouds. It will be added only for 3D that Plotly cannot draw. |

Nothing a model writes is ever run as code in the interface. Every block is data: it is parsed, checked against what
the block may contain, and drawn by the library. A block that fails the check is shown as a short notice, never as raw
JSON or SVG.

### Answer forms

Fenced blocks in the answer:

| Block | What it shows | Example content |
|---|---|---|
| LaTeX (exists) | Formulas and derivations | `$$\frac{a}{b}$$` |
| ` ```plot ` | Graphs of functions of x, with sliders for parameters | `{"x":[-5,5],"functions":[{"expr":"a*sin(b*x)"}],"params":[{"name":"a","min":0,"max":3,"value":1}]}` |
| ` ```plot3d ` | A surface z = f(x, y), rotatable, with sliders | `{"x":[-3,3],"y":[-3,3],"z":"sin(x)*cos(y)"}` |
| ` ```chart ` | Bar, line, scatter and pie charts from data | `{"kind":"bar","x":["A","B"],"series":[{"name":"2025","y":[3,5]}]}` |
| ` ```figure ` | A teaching figure in SVG: forces, beams, triangles, curves with labels | `<svg viewBox="0 0 200 100">…</svg>` |
| ` ```mermaid ` | Flowcharts and processes | `flowchart LR; A-->B` |

### The router chooses the form, not only the model

- The router reads a **presentation need** from the message: a function or curve to see, data to compare, a surface
  or 3D shape, a process with steps, or a figure for a physical or geometric situation. This is a general reading of
  what the person asks to see, not a list of school subjects.
- Only then does the prompt get `VISUAL_FORMAT`, with just the block types that fit. A plain question pays nothing
  for it and gets no picture.
- The instruction says to add a visual only when it makes the answer clearer, never as decoration.
- A visual need raises the minimum quality a little, because a weak model draws inaccurate figures.
- **Per-model capabilities** (`model-profiles.ts`) gain `visual: none | figures | interactive`, set from real tests
  with each model. A model without the ability is not sent the instruction, or is not chosen when the visual is
  central.
- The reply's details show the presentation, for example "Presentation: text + interactive graph".
- **Several providers in one answer.** In a team run, one model can calculate, another write the explanation, and a
  third draw the visual: they are tasks with roles, and the result is put together in one report. In the chat, one
  model answers and Orqestra draws its blocks, so everything looks the same whichever company made it.

### Fallbacks

- A block that cannot be read or drawn shows its title and a short notice ("The graph could not be drawn"), never
  raw JSON or SVG.
- A chart also offers its data as a table.
- While streaming, an unclosed block shows a quiet placeholder ("Drawing graph…").
- Copying the text keeps the blocks as text.
- In PDFs and exported documents, a block is still shown as a short notice for now. Still images are a later step.

## 3. The orchestra view (built)

Next: the Row view becomes the project's living tree (people, Orqestra, AI families, growing branches and products).
The plan and its phases are in [project-view-plan.md](project-view-plan.md).

The orchestra is the default view of the project panel on the right: the same panel as before, not a new workspace.
A segmented control switches between three views of the same data, and the choice is remembered
(`orqestra-panel-view`):

1. **Circle** (default): Orqestra in the center as the conductor, every available model on a ring around it.
2. **Row:** Orqestra on top, the models in rows below.
3. **Tree:** the classic, editable agent tree, unchanged. It is where you configure your own agents.

**A node** is a model, not a tool: "Claude Sonnet 5.5", "GPT-6.2 Sol", or "Claude Code" when a tool does not list its
models. It has the provider's logo and name.

- Idle models are dimmed.
- Active models get a soft pulse in the provider's colour and show their activity and time ("Writing · 4s").
- The Lead carries a small badge. Roles are dynamic: they come from what each model really did in this project (Lead,
  Planner, Builder, Reviewer...), never from a fixed Manager model.

**Lines are only drawn for real work moving:**

| Line | When |
|---|---|
| Orqestra → model | Orqestra has handed the model work: a chat reply or a team task in progress. |
| Reviewer → author | A review in progress of another model's work. |
| Old Lead → new Lead | A Lead handover, shown for two minutes. |

The ring in the circle view is where the models sit, not a connection. Nothing animates while nothing works, and
`prefers-reduced-motion` turns the animation off.

**Clicking a node** shows its status, roles, agents, calls, tokens, cost, average response time and last action.
These come from `usageEntries` and the calls under each reply. A fact that is not reported says so.

**Data.** `orchestraModel({tools, messages, lead, leadLog, graph, now})` in `ui/orchestra.mjs` is a pure function of
the project's real state:

- the connected AIs' model lists;
- the latest team run's tasks, outputs (now with model and effort), planning and usage entries;
- the streaming reply's `working` event;
- the stored Lead and the Lead log.

### The chat's status line

The chat no longer shows a Thinking/Writing block or a caret under a streaming reply. One small line shows who works
and on what, for example "Claude Sonnet 5.5 · Writing · 12s". It changes with the model that really works:

- The main process sends a `working` chat event when Orqestra assesses the task (no model yet, shown as
  "Orqestra · Assessing the task").
- It sends another every time a model attempt starts (`answering`, `planning`, `details`), with the provider, model
  and level.
- While a team run works, the orchestra's center shows "N models working".

After the reply, only the model's name sits under it; the details (complexity, cost, tokens, why this model) open on
click.

## Steps

| Step | Content | PR |
|---|---|---|
| 1 | Transparency: data in the route, attempts and `UsageEntry`; `replyFacts`; label with logo; panel with sections. In chat and team runs, for Dev and Commercial. | 1 |
| 2 | Orchestra view: `orchestraModel`, circle and row views next to the classic tree, the detail panel, animation driven by real events; the chat's status line. | Done |
| 3 | Answer forms with established libraries: `chart`, `plot`, `plot3d`, `figure`, `mermaid`; the presentation need in the router and `VISUAL_FORMAT`; real tests on all five models. | 3 |
| 4 | Provider features after approval: image generation (GPT Image), code execution through the API. | Needs approval |

Every step comes with unit tests, a visual check in the built app (light and dark), and a real test with the
models, paid from credits within the existing caps.
