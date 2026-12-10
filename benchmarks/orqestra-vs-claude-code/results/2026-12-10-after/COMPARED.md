# Before vs after the engine changes

Median per run unless the row says otherwise, before (results of the first benchmark) and after (this folder). Same spec, grader, machine, caps and arm order.

## Claude Code (one agent)

| | Before | After |
|---|---|---|
| Wall time | 3.3 min | 2.3 min (-29%, better) |
| Time to first file | 0.3 min | 0.2 min (-21%, better) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 100.0% (same) |
| Runs that passed every hidden test | 3 of 3 | 3 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 0 of 3 |
| Runs with a clean typecheck | 3 of 3 | 3 of 3 |
| Input tokens (all) | 466,050 | 351,886 (-24%, better) |
| Cached input tokens | 437,709 | 305,618 (-30%, worse) |
| Share of input from cache | 94% | 91% (-3%, worse) |
| Requests per run | 12 | 16 |
| Cached tokens per request | 35,187 | 16,979 (-52%, worse) |
| Output tokens | 21,333 | 16,480 (-23%, better) |
| Cost per run | $0.74 | $0.57 (-24%, better) |

## 0rqestra, several LLMs

| | Before | After |
|---|---|---|
| Wall time | 5.8 min | 4.0 min (-30%, better) |
| Time to first file | 1.8 min | 1.0 min (-45%, better) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 97.8% (-2%, worse) |
| Runs that passed every hidden test | 3 of 3 | 2 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 2 of 3 |
| Runs with a clean typecheck | 3 of 3 | 2 of 3 |
| Input tokens (all) | 201,174 | 314,099 (+56%, worse) |
| Cached input tokens | 30,761 | 47,463 (+54%, better) |
| Share of input from cache | 15% | 16% (+8%, better) |
| Requests per run | 15 | 26 |
| Cached tokens per request | 1,923 | 1,899 (-1%, worse) |
| Output tokens | 32,482 | 40,802 (+26%, worse) |
| Cost per run | $0.86 | $1.06 (+24%, worse) |
| Reviews | 7 | 13 (+86%, worse) |
| Rejections | 0 | 4 |

Cost covers Claude only: Codex tokens are counted above but not priced.

## 0rqestra, Claude only

| | Before | After |
|---|---|---|
| Wall time | 5.2 min | 3.4 min (-35%, better) |
| Time to first file | 1.6 min | 1.1 min (-32%, better) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 97.8% (-2%, worse) |
| Runs that passed every hidden test | 3 of 3 | 2 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 0 of 3 |
| Runs with a clean typecheck | 3 of 3 | 2 of 3 |
| Input tokens (all) | 135,102 | 178,565 (+32%, worse) |
| Cached input tokens | 31,090 | 45,748 (+47%, better) |
| Share of input from cache | 25% | 26% (+2%, better) |
| Requests per run | 15 | 22 |
| Cached tokens per request | 2,073 | 2,079 (same) |
| Output tokens | 48,952 | 51,667 (+6%, worse) |
| Cost per run | $1.59 | $1.84 (+16%, worse) |
| Reviews | 8 | 12 (+50%, worse) |
| Rejections | 0 | 0 |

Arm A (Claude Code) did not change: its numbers move only with run-to-run spread and the provider's speed on the day.

For Claude Code, requests are its turns (one turn can hold several model calls), so its cached tokens per request are not directly comparable with 0rqestra's.
