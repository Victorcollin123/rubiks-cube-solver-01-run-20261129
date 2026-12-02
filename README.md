# Rubik's Cube solver: Kociemba two-phase, six orientations, multi-round node-budgeted polish

[![competition](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/competition.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A solver for [make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): one program, `main.ts`, that answers every instance of a drawn set of ten scrambled 3×3×3 cubes with short move strings in the half-turn metric.

## How it works

- **Two-phase search.** Herbert Kociemba's two-phase algorithm as cubejs 1.3.2 implements it (`twophase.mjs`, MIT — see `NOTICE`), kept searching after its first solution for shorter ones within a fixed node budget, as Kociemba's own Cube Explorer does.
- **Six orientations.** The two-phase subgroup is ⟨U, D, R2, F2, L2, B2⟩, so which pair of faces is the UD axis changes the search. The solver tries one spin per UD axis (U, D, F, B, R, L on top), solves each rotated cube, maps the moves back to the original frame, and keeps the shortest. The rotation machinery (`main.ts`) is this entry's own: a whole-cube rotation is a permutation of the 54 facelets plus a renaming of the colours, derived from the facelet layout the kit documents.
- **Polish rounds.** The winning orientation is searched again with a larger node budget, accepting only a strictly shorter solution; then the runner-up orientation gets the same treatment (a different axis can hide a shorter solution the winner's axis cannot reach in budget); and while a polish round improves the best, the current best orientation is polished again at the new, shorter bound, up to two more rounds. A round only ever replaces the best with a strictly shorter solution, so the answers are never longer than the single-polish version's on any cube.
- **Always answered.** If no orientation finds a solution within budget, the solver falls back to the two-phase first solution (as the house baseline does), so every instance gets a valid answer.
- **Deterministic.** Every search is budgeted in nodes, never in wall-clock time, so two runs on the same set write the same bytes. Every candidate solution is replayed on the original cube before it is kept.

## Practice-set result

| | score | moves (i001–i010) |
| --- | --- | --- |
| House baseline (two-phase 1.0.0, first solution ≤ 22) | 564,967 | 21, 22, 22, 22, 22, 22, 22, 22, 22, 21 |
| This entry (v1, single polish) | 656,824 | 16, 19, 21, 21, 18, 20, 20, 19, 22, 21 |
| This entry (v2, multi-round polish) | **673,365** | 16, 19, 21, 21, 17, 20, 20, 19, 20, 21 |

Scored with the kit's own scorer (`program/scorer/score.ts`) on `practice/`; the practice score is indicative only — the scored set is drawn after the deadline.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, no dependencies, no network, no clock reads. One run answers all ten instances well inside the 60-second wall budget.

## Files

- `main.ts` — the entry: orientation machinery, budget allocation, driver.
- `cube.mjs`, `twophase.mjs` — the kit's two-phase solver components, verbatim (MIT).
- `NOTICE` — attribution for the above.
- `.makefun/owner.json` — the entrant's wallet.
