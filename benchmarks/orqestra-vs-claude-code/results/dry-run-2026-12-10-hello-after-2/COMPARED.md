# Before vs after the engine changes

Median per run, before (results of the first benchmark) and after (this folder). Same spec, grader, machine, caps and arm order.

## Claude Code (one agent)

| | Before | After |
|---|---|---|
| Wall time | 1.1 min | 1.2 min (+10%, worse) |
| Time to first file | 0.5 min | 0.2 min (-62%, better) |
| Hidden tests passed | 100% | 100% (same) |
| Input tokens (all) | 186,683 | 267,315 (+43%, worse) |
| Cached input tokens | 175,415 | 255,671 (+46%, better) |
| Share of input from cache | 94% | 96% (+2%, better) |
| Output tokens | 4,738 | 5,512 (+16%, worse) |
| Cost per run | $0.22 | $0.25 (+16%, worse) |

## 0rqestra, several LLMs

| | Before | After |
|---|---|---|
| Wall time | 3.2 min | 1.3 min (-58%, better) |
| Time to first file | 1.0 min | 0.7 min (-32%, better) |
| Hidden tests passed | 100% | 100% (same) |
| Input tokens (all) | 201,518 | 124,246 (-38%, better) |
| Cached input tokens | 28,255 | 7,796 (-72%, worse) |
| Share of input from cache | 14% | 6% (-55%, worse) |
| Output tokens | 20,404 | 10,217 (-50%, better) |
| Cost per run | $0.62 | $0.34 (-45%, better) |
| Reviews | 11 | 8 (-27%, better) |
| Rejections | 2 | 1 |

Cost covers Claude only: Codex tokens are counted above but not priced.

## 0rqestra, Claude only

| | Before | After |
|---|---|---|
| Wall time | 2.3 min | 1.6 min (-32%, better) |
| Time to first file | 1.0 min | 0.8 min (-19%, better) |
| Hidden tests passed | 100% | 100% (same) |
| Input tokens (all) | 56,566 | 34,746 (-39%, better) |
| Cached input tokens | 21,527 | 18,485 (-14%, worse) |
| Share of input from cache | 38% | 53% (+40%, better) |
| Output tokens | 18,487 | 10,892 (-41%, better) |
| Cost per run | $0.58 | $0.32 (-45%, better) |
| Reviews | 5 | 3 (-40%, better) |
| Rejections | 0 | 0 |

Arm A (Claude Code) did not change: its numbers move only with run-to-run spread and the provider's speed on the day.
