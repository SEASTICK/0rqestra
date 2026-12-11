# Before vs after the engine changes

Median per run unless the row says otherwise, before (the run after the six speed fixes, results/2026-12-10-after) and after (this folder). Same spec, grader, machine, caps and arm order.

## Claude Code (one agent)

| | Before | After |
|---|---|---|
| Wall time | 2.3 min | 2.5 min (+5%, worse) |
| Time to first file | 0.2 min | 0.2 min (+9%, worse) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 100.0% | 100.0% (same) |
| Runs that passed every hidden test | 3 of 3 | 3 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 0 of 3 |
| Runs with a clean typecheck | 3 of 3 | 3 of 3 |
| Input tokens (all) | 351,886 | 491,030 (+40%, worse) |
| Cached input tokens | 305,618 | 468,955 (+53%, better) |
| Share of input from cache | 91% | 94% (+3%, better) |
| Requests per run | 16 | 16 |
| Cached tokens per request | 16,979 | 25,130 (+48%, better) |
| Output tokens | 16,480 | 16,988 (+3%, worse) |
| Cost per run | $0.57 | $0.60 (+5%, worse) |

## 0rqestra, several LLMs

| | Before | After |
|---|---|---|
| Wall time | 4.0 min | 3.2 min (-20%, better) |
| Time to first file | 1.0 min | 1.0 min (same) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 97.8% | 66.7% (-32%, worse) |
| Runs that passed every hidden test | 2 of 3 | 2 of 3 |
| Runs that failed, got stuck or hit a cap | 2 of 3 | 1 of 3 |
| Runs with a clean typecheck | 2 of 3 | 2 of 3 |
| Input tokens (all) | 314,099 | 234,980 (-25%, better) |
| Cached input tokens | 47,463 | 49,000 (+3%, better) |
| Share of input from cache | 16% | 20% (+30%, better) |
| Requests per run | 26 | 20 |
| Cached tokens per request | 1,899 | 2,450 (+29%, better) |
| Output tokens | 40,802 | 30,363 (-26%, better) |
| Cost per run | $1.06 | $0.84 (-21%, better) |
| Reviews | 13 | 11 (-15%, better) |
| Rejections | 4 | 4 |

Cost covers Claude only: Codex tokens are counted above but not priced.

## 0rqestra, Claude only

| | Before | After |
|---|---|---|
| Wall time | 3.4 min | 3.5 min (+4%, worse) |
| Time to first file | 1.1 min | 1.1 min (+2%, worse) |
| Hidden tests passed (median) | 100% | 100% (same) |
| Hidden tests passed (mean) | 97.8% | 100.0% (+2%, better) |
| Runs that passed every hidden test | 2 of 3 | 3 of 3 |
| Runs that failed, got stuck or hit a cap | 0 of 3 | 0 of 3 |
| Runs with a clean typecheck | 2 of 3 | 3 of 3 |
| Input tokens (all) | 178,565 | 144,162 (-19%, better) |
| Cached input tokens | 45,748 | 40,724 (-11%, worse) |
| Share of input from cache | 26% | 25% (-2%, worse) |
| Requests per run | 22 | 19 |
| Cached tokens per request | 2,079 | 2,064 (same) |
| Output tokens | 51,667 | 44,043 (-15%, better) |
| Cost per run | $1.84 | $1.51 (-18%, better) |
| Reviews | 12 | 8 (-33%, better) |
| Rejections | 0 | 0 |

Arm A (Claude Code) did not change: its numbers move only with run-to-run spread and the provider's speed on the day.

For Claude Code, requests are its turns (one turn can hold several model calls), so its cached tokens per request are not directly comparable with 0rqestra's.
