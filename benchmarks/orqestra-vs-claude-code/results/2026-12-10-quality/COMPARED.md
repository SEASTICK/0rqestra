# Before vs after the engine changes

Median per run unless the row says otherwise, before (results of the first benchmark) and after (this folder). Same spec, grader, machine, caps and arm order.

## Claude Code (one agent)

| | Before | After |
|---|---|---|
| Wall time | 3.3 min | 2.5 min (-25%, better) |
| Time to first file | 0.3 min | 0.2 min (-14%, better) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 100.0% (same) |
| Runs that passed every hidden test | 3 of 3 | 3 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 0 of 3 |
| Runs with a clean typecheck | 3 of 3 | 3 of 3 |
| Input tokens (all) | 466,050 | 491,030 (+5%, worse) |
| Cached input tokens | 437,709 | 468,955 (+7%, better) |
| Share of input from cache | 94% | 94% (same) |
| Requests per run | 12 | 16 |
| Cached tokens per request | 35,187 | 25,130 (-29%, worse) |
| Output tokens | 21,333 | 16,988 (-20%, better) |
| Cost per run | $0.74 | $0.60 (-20%, better) |

## 0rqestra, several LLMs

| | Before | After |
|---|---|---|
| Wall time | 5.8 min | 3.2 min (-44%, better) |
| Time to first file | 1.8 min | 1.0 min (-45%, better) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 66.7% (-33%, worse) |
| Runs that passed every hidden test | 3 of 3 | 2 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 1 of 3 |
| Runs with a clean typecheck | 3 of 3 | 2 of 3 |
| Input tokens (all) | 201,174 | 234,980 (+17%, worse) |
| Cached input tokens | 30,761 | 49,000 (+59%, better) |
| Share of input from cache | 15% | 20% (+40%, better) |
| Requests per run | 15 | 20 |
| Cached tokens per request | 1,923 | 2,450 (+27%, better) |
| Output tokens | 32,482 | 30,363 (-7%, better) |
| Cost per run | $0.86 | $0.84 (-2%, better) |
| Reviews | 7 | 11 (+57%, worse) |
| Rejections | 0 | 4 |

Cost covers Claude only: Codex tokens are counted above but not priced.

## 0rqestra, Claude only

| | Before | After |
|---|---|---|
| Wall time | 5.2 min | 3.5 min (-33%, better) |
| Time to first file | 1.6 min | 1.1 min (-31%, better) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 100.0% (same) |
| Runs that passed every hidden test | 3 of 3 | 3 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 0 of 3 |
| Runs with a clean typecheck | 3 of 3 | 3 of 3 |
| Input tokens (all) | 135,102 | 144,162 (+7%, worse) |
| Cached input tokens | 31,090 | 40,724 (+31%, better) |
| Share of input from cache | 25% | 25% (same) |
| Requests per run | 15 | 19 |
| Cached tokens per request | 2,073 | 2,064 (same) |
| Output tokens | 48,952 | 44,043 (-10%, better) |
| Cost per run | $1.59 | $1.51 (-5%, better) |
| Reviews | 8 | 8 (same) |
| Rejections | 0 | 0 |

Arm A (Claude Code) did not change: its numbers move only with run-to-run spread and the provider's speed on the day.

For Claude Code, requests are its turns (one turn can hold several model calls), so its cached tokens per request are not directly comparable with 0rqestra's.
