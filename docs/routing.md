# Intelligent routing

Orqestra picks the model and reasoning level for each piece of work: a chat answer, a team task, or one agent in the
Tool Engine. All three use one router (`apps/desktop/src/main/intelligent-routing.ts`), created once in `main.ts`.
The aim is **the cheapest choice expected to be good enough**. The dearest model is not assumed to be the best.

## How a choice is made

1. **The task is assessed** (`assessTask`): its kind (chat, writing, research, analysis, code, test, security, data,
   design) and a score. Analysis, multi-step reasoning, several deliverables, review, attached images or PDFs, and
   earlier failed attempts each raise the score. Small edits lower it. Swedish and English words both count. The score
   gives the **quality needed**, on a 1–5 scale: 2.5 for a quick question, 0.8 more per point, at most 4.6.
   In a chat, a hybrid assessment can adjust the score; see below.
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

## Hybrid assessment in the chat

The rules look at signals, not at single words such as "Euler":

- **Technical subject matter**, by word stems that also match inside Swedish compounds (`differentialekvationen`,
  `knäckningsformel`, `tröghetsmoment`), and mathematical notation such as `x^2`, `∫` or `dy/dx`.
- **Reasoning asked for**: derive, prove, show that (`härled`, `bevisa`, `visa att`). Together with technical content
  it counts as multi-step reasoning.
- **A complete answer asked for**: every step, all variables, in detail.
- **Several questions or instructions** in one message.

Only the person's latest message counts, not earlier turns. The rules also say whether they are sure:

- **Clear**: small talk, a short message with no signal, or a message with at least three strong signals. The rules
  decide alone, and nothing extra is paid.
- **Uncertain**: everything in between. With Auto and Orqestra AI, the cheapest model is asked first how hard the
  message is, on a scale from 1 to 5 (`orqestra-ai/complexity-advisor.ts`). It is asked with reasoning switched off,
  at most 200 tokens and 6 seconds. The rating may raise the need as far as it judges, but lower it by at most one
  step below the rules. If the check fails, times out or gives no usable answer, the rules decide. The check's cost
  is added to the reply's cost.

Only Orqestra AI's own models take part: a subscription tool (Claude Code, Codex) is not asked to judge.

### What the person sees

Under every answer that Auto chose, the label **Orqestra AI** can be clicked. It opens the chosen model, the reasoning
level, the estimated complexity (1–5), why the model was chosen (and the quick check's rating, if it was asked), the
actual cost including the check, tokens, and response time. Only values that were actually reported are shown.

### Tested with real models (December 2026)

15 chat messages through the commercial gateway as the test user. Every answer was checked automatically and passed:

| Message | Rules | Quick check | Chosen | Cost (USD) |
|---|---|---|---|---|
| "Hej." | light, clear | – | Haiku | 0.00001 |
| Euler's buckling formula, every step and variable | strong, clear | – | Sol, medium | 0.011 |
| Bayes with a positive test | strong, clear | – | Sol, high | 0.0018 |
| How a hash table works, lookup complexity | light, uncertain | 2 | Haiku | 0.0006 |
| Solve 2x² − 7x + 3 = 0 with steps | strong, uncertain | 2 | Luna, low | 0.00013 |
| Integral of x·eˣ from 0 to 1 | strong, uncertain | 2 | Luna, low | 0.00016 |
| Design a distributed lock that survives partitions | light, uncertain | 4 | Sonnet | 0.031 |
| Interest rates and the Swedish housing market | standard, uncertain | 3 | Luna, high | 0.0012 |

The Euler derivation that went to Haiku with a sign error before now goes to GPT-6.2 Sol. Its derivation is correct
and consistent in sign (M = −EI·w″ and M = P·w give w″ + (P/EI)·w = 0, hence P = π²EI/L²). The quick check took about
1.2 seconds and cost about 0.00004 USD each time. The first version asked Claude Haiku with 60 tokens, and two of
eight checks gave no answer: Haiku spent its tokens before the JSON was written. The check now uses a model whose
reasoning can be switched off, with more room, and still reads a level from a reply cut off after it.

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
- The rules work with signals and word stems. A short message with no signal counts as clearly simple and is not
  checked, so a short request that is really hard ("Explain quantum entanglement.") can be routed too low. Outside
  the chat (team tasks, the Tool Engine), it is then escalated only if a test or review catches it.
- The quick check is itself a small model's judgement. It rated a proof that the sum of two odd numbers is even as 1,
  which is right, but it can also be wrong. It can lower the need by at most one step below the rules.
- The quick check adds about a second before the answer starts, for uncertain messages only.
