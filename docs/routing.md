# Intelligent routing

Orqestra picks the model and reasoning level for each piece of work: a chat answer, a team task, or one agent in the
Tool Engine. All three use one router (`apps/desktop/src/main/intelligent-routing.ts`), created once in `main.ts`.
The aim is **the cheapest choice expected to be good enough**. The dearest model is not assumed to be the best.

## How a choice is made

1. **The task is assessed** (`assessTask`): its kind (chat, writing, research, analysis, code, test, security, data,
   design) and a score. Analysis, multi-step reasoning, several deliverables, review, attached images or PDFs, and
   earlier failed attempts each raise the score. Small edits lower it. Swedish and English words both count. The score
   gives the **quality needed**, on a 1–5 scale: 2.5 for a quick question, 0.8 more per point, at most 4.6.
2. **Every model × level is rated** for expected quality:
   - the model's profile for that kind of task (`model-profiles.ts`), averaged with its agentic score for Tool
     Engine work;
   - plus the level's effect: none −0.45, low −0.2, medium 0, high +0.2, xhigh +0.32, max +0.4;
   - plus what Orqestra has learned from **verified** outcomes for that model and kind of task.
3. **Cost** is estimated from the model's real input and output prices, which the gateway lists. More reasoning
   multiplies the expected output.
4. **The cheapest option whose quality is enough wins.** Quality above what is needed lowers the cost a little in the
   comparison, so a near-tie goes to the better model. When nothing is enough, the highest quality wins.
5. Options that would cost more than **what is left of the budget** are left out. A model that cannot take the
   attachments, or lacks tools for agent work, is never chosen.

## The five models

| Model | Profile, in short | Levels |
|---|---|---|
| GPT-6.2 Sol | Strongest at code, analysis and agent work (4.6) | low – max |
| GPT-6 Luna | Small and fast. Good at analysis and chat for its price | none – max |
| GPT-5.6 Terra | Earlier generation. Highest output price, not the strongest. Reads no PDFs | – |
| Claude Sonnet 5.5 | Strongest at writing, design and research | – |
| Claude Haiku 5.5 | Fast and cheap for short answers and simple writing | – |

The profiles are Orqestra's first estimates, not benchmarks. Verified outcomes move them per model and kind of task.

## Reasoning levels

- The levels come from the gateway (`GET /models` → `orqestra.efforts`). They are not hardcoded.
- The chosen level is sent as it is: medium stays medium.
- A level is sent only to a model that takes it.
- In the Tool Engine, a lead model the person chose keeps that model, and the router picks only its level.

## Escalation

- In the Tool Engine, a failed `run_tests` counts only **after the agent has changed files**. In a bug fix, the
  tests fail before anything is done, and that failure is the task, not a failure of the agent's work.
- On a counted failure, the router chooses again with the failure counted. The new choice must change something:
  a higher level on the same model, or another model. It is again the cheapest choice that is good enough, not the
  dearest.
- An agent cannot finish as done in the same step as failing tests. A reviewer can, because a failing test is its
  verdict.

## Model switches and encrypted reasoning

GPT-6 models return their reasoning encrypted (`orqestra_reasoning`). The engine stores it on the answer, together
with the model that wrote it (`carryModel`). It is sent back only to that same model. After a switch, the earlier
model's reasoning stays behind.

## How many agents

The lead is told how many agents the task is sized for:

| Task score | Agents in all |
|---|---|
| 0 or below | 2: the lead and a reviewer |
| 1–2 | 5: the lead, up to three workers and a reviewer |
| Higher | Up to the run's limit (12) |

The last place is always kept for a reviewer.

## What is recorded

`routing-outcomes.json` holds aggregates per model and kind of task. It never holds prompts. Two numbers are kept
apart:

- **Technical**: the call worked. A provider error or a stop is a technical failure, never a quality verdict.
- **Verified**: tests passed or failed after a change, or a review approved or rejected the work.

Only verified outcomes change the expected quality.

## Tested with real models (December 2026)

All calls went through the commercial gateway as the test user. Each answer or result was checked by an independent
check: a fixed answer, or hidden acceptance tests the agents never saw.

| Case | Choice | Check | Time | Cost (USD) |
|---|---|---|---|---|
| Quick question | Haiku | correct | 1.8 s | 0.00001 |
| Short email (Swedish) | Haiku | correct | 2.1 s | 0.00006 |
| Percentage | Luna, low | correct | 2.5 s | 0.00003 |
| Multi-step proof | Sonnet | correct (401) | 6.5 s | 0.0074 |
| Image | Sonnet | correct | 2.4 s | 0.00014 |
| PDF | Haiku | correct | 1.9 s | 0.0002 |
| Bug fix (Tool Engine) | Luna, xhigh, 1 agent | own and hidden tests pass | 8 s | 0.0005 |
| Two parallel modules | 3 × Luna, xhigh; Sonnet reviews | own and hidden tests pass | 55 s | 0.042 |
| Hard spec | Luna, xhigh | own and hidden tests pass | 15 s | 0.0014 |
| Failing test → escalation | Luna, xhigh → Sol, low | own and hidden tests pass; no reasoning sent to the wrong model | 25 s | 0.015 |
| Cost cap 0.03 USD, parallel agents | 4 × Luna, xhigh; Sonnet reviews | stopped at the cap after 0.0075; own tests pass | 62 s | 0.0075 |

The same bug fix cost 0.017 USD on Sonnet before a routing error was fixed: an asked need of the same tier as the task
raised the quality needed. It now costs 0.0005 USD on Luna, with the same result.

## Known limits

- The profiles are estimates. With few verified outcomes, the router relies on them.
- A run can stop well before its cap: each turn reserves its largest possible output, and on Sonnet that is more
  than a small cap has left.
- Escalation reacts to tests and reviews only. Work without tests is not checked before the review.
- The score comes from keywords. A short request that is really hard can be routed too low. It is then escalated
  only if a test or review catches it.
