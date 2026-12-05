# The project view: the Row view as the project's living tree

Status: plan and visual concept, not built. Philip decides before the larger steps (see "Decisions").

The Row view in the project panel becomes the main, dynamic project view. Circle, Row and the classic tree all stay.
The style stays minimal, with the existing logo and colours; animations use violet, with discreet gold for reviews,
people and products. Every node, line and moving light comes from a real event, never a simulation (rule 4).

## The four levels

| Level | Shows | Built from (exists today) | Missing |
|---|---|---|---|
| 1. People | Every member of the project: picture, name, presence | Shared projects and members (`teams/teams-service.ts`), profile pictures (`set_my_avatar`), presence over Supabase Realtime (`teams/presence.ts`), team chat, shared tasks with a holder (`teams/shared-tasks.ts`) | Assigning a task to a person from the view; writing to an agent from its node |
| 2. Orqestra | The conductor in the middle: what it does now | The Manager Bridge is code (`teams/multiplayer/bridge.ts`); the chat's Lead is chosen per task (`main/lead.ts`) | The Row view stops showing a fixed Manager model; "Lead" is a mark on whichever model leads now |
| 3. AI families | Claude, OpenAI, Gemini, DeepSeek, Kimi, Mistral, Others: fixed places, connected or not | Connected tools and their models (`aiTools`), the Add AI catalogue (`connections:catalog`), the logos (`ui/ai-logos.mjs`) | Grouping by family in a fixed order; "Others" as one node that opens |
| 4. Models, agents, products | Branches that grow while a model or agent really works, fold when done, products under the branch that made them | The chat's `working` event; team runs' outputs, reviews and usage entries; the Tool Engine's `agent` events (model, kind, status); products with preview (`placedProducts`) | Which agent started which (`parentId`); sub-agents beyond one level; the model and family of teammates' agents in Live Sync |

## How it behaves

- **Fixed places.** The families sit in one fixed order, left to right, and never move. Connected families are solid;
  families that are not connected are dashed and dimmed; the rest share one "Others" node. A branch only ever grows
  downwards from its family, so the workspace does not jump.
- **Branches from events.** A model that starts working (a chat reply, a team task, a delegated subtask, a review)
  grows as a node under its family. Several at once give several branches. A sub-agent hangs under the agent that
  started it. When it stops, the branch folds softly into a "2 earlier" chip under the family, which opens again: the
  history is the project's own records (messages, runs, usage entries), so nothing new needs storing.
- **Lines and lights.** A faint line shows where a branch belongs. A moving light shows an event while it happens:
  a person's message to Orqestra, Orqestra assigning work, an agent delegating, a review (gold), a Lead handover, a
  task given to a person. No event, no light.
- **Products.** Documents, code, presentations and sites from `placedProducts` grow under the branch that made them.
  A click opens the existing preview, its versions, and who contributed (people from the task holders, models from
  the run's outputs and usage entries).
- **Scale.** One branch per family is shown; more agents in the same family stack as a small cluster behind it with a
  "+7 agents" chip that opens them. The view gets the classic tree's zoom and pan. Tested with 3, 20 and 50 agents.
- **Motion.** Nodes grow and fade (transform and opacity only). Reduced motion turns all movement off; the lines stay.

## Phases

1. **The tree in the Row view.** Levels 1 to 3, and branches from the events that exist today (chat, team runs,
   reviews, Lead). Folding with history. Products under their branch. Interface only: no engine or database change.
2. **Lines, zoom and scale.** Lights for the real events; zoom and pan; clusters and chips. Interface only.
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
