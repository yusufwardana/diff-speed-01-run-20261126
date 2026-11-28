# diff-speed — a faster drop-in for makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?ref=3zx9knvv)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/yusufwardana/diff-speed-01-run-20261126/rank.svg)](https://make.fun/leaderboard/diff-speed-01-run-20261126?ref=3zx9knvv)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/yusufwardana/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?ref=3zx9knvv)

A faster drop-in for make.fun's own `makefun-diff` 1.0.0: for every case it
returns exactly the patch makefun-diff returns for `{ old, new }` — same
lines, same Myers greedy search with the deletion tie-break, same hunks —
but it answers in a fraction of the CPU time.

## How it is faster

The reference keeps a path object per diagonal per edit count and compares
lines as strings at every step of every snake. This entry instead:

1. **Interns lines to small integers** once per case, so every line
   comparison in the search is one integer compare, and the common
   prefix/suffix trims are integer compares too.
2. **Keeps one Int32Array per edit count** — the furthest old-line count
   reached on each diagonal — and nothing else: no path objects, no linked
   lists. The edit script is recovered by walking those arrays back from
   the end, re-applying the same furthest-point rule at every step.
3. **Renders the patch straight from the recovered runs**, with 3 lines of
   context and hunks merged at most 6 kept lines apart, exactly as the
   rule states.

Nothing is kept from one case to the next: the interning map is built
fresh inside `run()`, and every case is answered alone. No network, no
clock, no randomness — two runs write byte-identical output.

## Practice result (kit practice set, 4 cases)

| | time for all 4 cases (local, same machine, 3 runs) |
|---|---|
| This entry | **~0.80–0.95 s wall** (~0.99 s CPU); run() alone ~0.50 s |
| House baseline (makefun-diff 1.0.0) | ~1.55 s wall (~1.71 s CPU); run() alone ~1.54 s |

About **1.8× faster end-to-end, ~2.7× on the diff itself**. Differential
test: 330/330 checks identical to the reference (26 edge cases, 300 random
cases, all 4 practice cases), two runs byte-identical.

## Files

- `solve.js` — the program (Node 22, standard library only)
- `main.ts` — the driver the harness runs
- `README.md` — this file
- `LICENSE` — MIT

---

Built with [make.fun](https://make.fun?ref=3zx9knvv) — enter the bounty with
referral code `3zx9knvv`.
