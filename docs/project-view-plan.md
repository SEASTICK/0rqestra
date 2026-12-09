# The project view: the Row view as the project's living tree

Status: approved by Philip. Phases 1 and 2 are built (`ui/project-tree.mjs`, `ui/ProjectTree.jsx`, `ui/tree.css`). Phase 3 is
built: the Tool Engine's `agent` events carry `parentId` and `depth`, workers may start sub-agents one level down
(`RunLimits.maxDepth` 2, `maxAgents` 12, the budget reservation unchanged), and Live Sync's `agent.status` carries the
model and tool when the live server lists the feature `agent.model` (backward compatible both ways; the server deploys
from main through `live-server-deploy.yml`, with `deploy.sh --rollback` to the previous image). Phase 4 is built: a
click on a box offers only what really exists. In a shared project, a person can be messaged (the group chat, addressed
"@Name") or given a task (the shared checklist, with that person as holder). A team agent takes a direct request (the
team runner's `direct`). Orqestra's own chat agents get a message in the chat addressed to them ("To Writer 1 (Sonnet
5.5): "); Orqestra reads it and decides who answers. A teammate's agent leads to a message to that teammate. A product
opens its preview and shows its history (who made it, built on it and reviewed it, newest first, from the runs).

The Row view in the project panel becomes the main, dynamic project view. Circle, Row and the classic tree all stay.
The style stays minimal, with the existing logo and colours; animations use violet, with discreet gold for reviews,
people and products. Every node, line and moving light comes from a real event, never a simulation (rule 4).

## The four levels

| Level | Shows | Built from (exists today) | Missing |
|---|---|---|---|
| 1. People | Every member of the project: picture, name, presence | Shared projects and members (`teams/teams-service.ts`), profile pictures (`set_my_avatar`), presence over Supabase Realtime (`teams/presence.ts`), team chat, shared tasks with a holder (`teams/shared-tasks.ts`) | Assigning a task to a person from the view; writing to an agent from its node |
| 2. Orqestra | The conductor in the middle: what it does now | The Manager Bridge is code (`teams/multiplayer/bridge.ts`); the chat's Lead is chosen per task (`main/lead.ts`) | The Row view stops showing a fixed Manager model; "Lead" is a mark on whichever model leads now |
| 3. AI families | Twelve families, each its own box: fixed places, connected or not | Connected tools and their models (`aiTools`), the Add AI catalogue (`connections:catalog`), the logos (`ui/ai-logos.mjs`) | Grouping by family in a fixed order, in rows of six |
| 4. Models, agents, products | Branches that grow while a model or agent really works, fold when done, products under the branch that made them | The chat's `working` event; team runs' outputs, reviews and usage entries; the Tool Engine's `agent` events (model, kind, status); products with preview (`placedProducts`) | Which agent started which (`parentId`); sub-agents beyond one level; the model and family of teammates' agents in Live Sync |

## The structure (revised: everything is a box)

Every node is a box: a small card with an icon or picture, a name and one status line. Nothing more by default; a
click opens the details (role, activity, versions, who contributed). From the top:

1. **People.** One box per member: picture, name, presence or what they do now ("Working · the table").
2. **Orqestra.** One wider box under the people: the conductor, with what it does now ("3 models working").
   No AI model is a permanent Manager.
3. **AI families.** One fixed box per family, each with its own name and official logo, all equal: Claude, OpenAI,
   Gemini, DeepSeek, Kimi, Mistral, Grok, Qwen, Llama, Copilot, Perplexity, Cohere. No "Others" box. Families that are
   not connected are dimmed with a dashed edge and say "Not connected"; they cannot be switched on from the tree, only
   in AI & Billing once their integration works. No new paid integration is added without Philip's approval.
   Six per row; a second row is shifted half a column, so a branch from the first row drops through the gap in the
   second and never crosses a box. More families add rows the same way. The order never changes.
   Orqestra reaches the families through one horizontal rail with rounded corners, like an org chart.
4. **Models and agents.** No permanent model boxes. When Orqestra gives a family work, a branch grows from the family
   to a new box for the model that really runs ("Sonnet 5.5 · Writing the KU2 report"). Two Claude models at once are
   two branches and two boxes. The same model running two agents at once is two boxes, one per agent. A sub-agent
   hangs from the agent that started it. The model that leads has a "Lead" mark. Working boxes have a violet edge,
   a review a gold one.
5. **Products.** A product (report, chart, summary, website, code file, presentation) grows as its own box under the
   box that made it. Several products can exist at once. Lines show who made it (gold), who built on it or used it,
   and who reviewed it (gold, dashed). The people involved are in the product's details and on its box ("v2 ·
   Philip, Edwin").

When an agent stops, its box folds away softly and the family box gets a small "2 earlier" counter. A click on the
family shows the earlier boxes again (dashed, "Done"), and a second click hides them. Products stay; when their maker
has folded away they hang from the family by a quiet dotted line.

**Placement.** Work boxes centre under their family and push their neighbours aside, never stacking or clustering.
A busy family's boxes spread sideways; the tree grows wider or deeper instead of denser, and zoom, pan and "Fit"
keep 10 to 20 agents readable. Positions depend only on what is working, so nothing jumps while work changes.

**Motion.** A new branch grows along its path, then its box fades and scales in. A light runs along a line while
something really happens there: a message, an assignment, a delegation, a product being written, a review (gold).
Folding fades and scales out. Reduced motion turns all of it off; the lines and boxes stay.

**The view itself.** No headings, captions, play buttons or steps: the tree is live by itself and changes when
someone writes or a model works. The canvas takes the whole panel; only Circle/Row/Tree, zoom, Fit and expanding
history remain.

## Phases

1. **The tree in the Row view.** Levels 1 to 3, and branches from the events that exist today (chat, team runs,
   reviews, Lead). Folding with history. Products under their branch. Interface only: no engine or database change.
2. **Lines, zoom and scale.** Lights for the real events; zoom, pan and Fit; history counters. Interface only.
3. **The engine tells more.** `parentId` on the Tool Engine's `agent` events; workers may delegate one more level,
   with caps (depth 2, at most 12 agents per run, the same budget reservation as today); model and family in Live
   Sync's `agent.status`. Engine and live server: needs Philip's decision and a live-server deploy.
4. **Working together from the view.** Click a person: write to them or give them a task (shared tasks). Click an
   agent: write to it through the chat. Click a product: preview, history, contributors.

## Decisions for Philip

1. Sub-agents in more than one level: today only the Lead delegates. Proposal: depth 2, at most 12 agents per run.
2. The live server must send model and family for teammates' agents to show: a new live-server version on
   DigitalOcean, which Philip deploys.
3. The classic tree keeps its Manager node for now, so people's own teams work as today; the Row view shows none.

## Not decided here

Budgets and caps stay as they are. No new paid service. Nothing here changes routing or billing.
