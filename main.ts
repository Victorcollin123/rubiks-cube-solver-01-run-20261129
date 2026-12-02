// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// Strategy (all budgets in search nodes, never the clock, so two runs on the same
// set write the same bytes):
//   1. Sweep six orientations of the cube (one spin per choice of UD axis) with
//      Kociemba's two-phase search, keeping the two shortest solutions it finds
//      within a fixed node budget per orientation.
//   2. Polish the best orientation with a larger node budget, accepting only a
//      strictly shorter solution.
//   3. Polish the runner-up orientation too: a different axis can hide a
//      shorter solution the winner's axis cannot reach in budget.
//   4. If any polish round improved the best, polish the current best
//      orientation once more at the new, shorter bound.
//   5. Fall back to the two-phase first solution (as the house baseline does)
//      if the sweep finds nothing, so every instance is always answered.
// Every candidate solution is replayed on the original cube before it is kept.
// A polish round only ever replaces the best with a strictly shorter solution,
// so v2's answers are never longer than v1's on any cube.
//
// The two-phase search itself is the kit's twophase.mjs (Kociemba's algorithm as
// cubejs 1.3.2 implements it; MIT, see NOTICE). The orientation machinery below
// is this entry's own: a whole-cube rotation is a permutation of the 54 facelets
// plus a renaming of the colours, derived from the facelet layout cube.mjs
// documents (Kociemba order, faces U, R, F, D, L, B).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The search never looks for a solution longer than this (God's number is 20
// in the half-turn metric; the house baseline uses 22).
const MAX_LEN = 22;
// Nodes per orientation in the sweep, nodes in the polish pass. Calibrated on
// the practice set: a shallow sweep (half a million nodes finds a solution on
// at least one axis for every practice cube) plus a deep polish of the winning
// orientation beats a deeper sweep at the same total node budget, and 60M
// nodes for the whole set keeps the run comfortably inside the 60-second wall
// even at the slowest node rate measured locally (~1.5M nodes/s).
const SWEEP_NODES = 500_000;
const POLISH_NODES = 3_000_000;

const FACES = 'URFDLB';

// ---------------------------------------------------------------- rotations
// A facelet's 3D position, from the net cube.mjs documents: U is read with F at
// the bottom of its picture, D with F at the top, and R, F, L, B with U at the
// top. x is R-ward, y is U-ward, z is F-ward; each coordinate is -1, 0 or 1.
function faceletPos(idx) {
  const f = (idx / 9) | 0;
  const n = idx % 9;
  const r = (n / 3) | 0;
  const c = n % 3;
  switch (FACES[f]) {
    case 'U': return [c - 1, 1, r - 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'F': return [c - 1, 1 - r, 1];
    case 'B': return [1 - c, 1 - r, -1];
    case 'R': return [1, 1 - r, 1 - c];
    case 'L': return [-1, 1 - r, c - 1];
    default: throw new Error('bad face');
  }
}

const NORMALS = { U: [0, 1, 0], D: [0, -1, 0], F: [0, 0, 1], B: [0, 0, -1], R: [1, 0, 0], L: [-1, 0, 0] };
const POS_INDEX = new Map();
for (let i = 0; i < 54; i++) {
  POS_INDEX.set(faceletPos(i).join(',') + '|' + NORMALS[FACES[(i / 9) | 0]].join(','), i);
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const neg = (a) => [-a[0], -a[1], -a[2]];
const eq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

// All 24 whole-cube rotations. A rotation is fixed by where it sends the U
// normal and the F normal (six choices for the first, four for the second);
// the image of the R normal follows from right-handedness (R = U x F).
// Each rotation carries:
//   perm    new string position for each old facelet (the sticker moves),
//   sigma   the new letter of each old colour (the face's centre moves too),
//   faceMap the old face of each new face (to map solution moves back).
// A rotated cube's string is out[perm[i]] = sigma[s[i]]: the sticker at old
// position i moves to perm[i], and its colour is renamed to the face that
// colour's centre now sits on, so the rotated string's centres stay standard
// and Cube.fromFacelets accepts it.
const ROTATIONS = [];
for (const uImg of Object.values(NORMALS)) {
  for (const fImg of Object.values(NORMALS)) {
    if (eq(fImg, uImg) || eq(fImg, neg(uImg))) continue;
    const xImg = cross(uImg, fImg);
    const rot = (v) => [
      xImg[0] * v[0] + uImg[0] * v[1] + fImg[0] * v[2],
      xImg[1] * v[0] + uImg[1] * v[1] + fImg[1] * v[2],
      xImg[2] * v[0] + uImg[2] * v[1] + fImg[2] * v[2],
    ];
    const perm = new Array(54);
    for (let i = 0; i < 54; i++) {
      perm[i] = POS_INDEX.get(rot(faceletPos(i)).join(',') + '|' + rot(NORMALS[FACES[(i / 9) | 0]]).join(','));
    }
    const faceMap = {};
    const sigma = {};
    for (const f of FACES) {
      const f2 = [...FACES].find((ff) => eq(NORMALS[ff], rot(NORMALS[f])));
      faceMap[f2] = f;
      sigma[f] = f2;
    }
    ROTATIONS.push({ perm, faceMap, sigma });
  }
}
if (ROTATIONS.length !== 24) throw new Error('expected 24 rotations');

// One spin per UD axis: rotations 0, 4, 8, 12, 16, 20 put U, D, F, B, R, L
// on top in turn. The two-phase subgroup is <U, D, R2, F2, L2, B2>, so the
// axis is what changes the search; the spin only reorders it.
const SWEEP_ROTS = [0, 4, 8, 12, 16, 20];

function rotateStr(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = rot.sigma[s[i]];
  return out.join('');
}

// A solution found on the rotated cube, mapped back to the original frame:
// a move on new face f' is the same turn (a proper rotation keeps clockwise
// clockwise) of the old face that rotated onto f'.
function mapMovesBack(moves, rot) {
  return moves.map((m) => FACES.indexOf(rot.faceMap[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}

// ---------------------------------------------------------------- the solver
function solveCube(facelets) {
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) return null;
  const found = [];
  for (const k of SWEEP_ROTS) {
    const rotated = Cube.fromFacelets(rotateStr(facelets, ROTATIONS[k]));
    if (rotated === null) continue;
    const { moves } = solve(rotated, { maxLength: MAX_LEN, nodes: SWEEP_NODES, first: false });
    if (moves === null) continue;
    const back = mapMovesBack(moves, ROTATIONS[k]);
    if (cube.clone().apply(back).isSolved()) found.push({ rot: k, moves: back });
  }
  if (found.length === 0) {
    // No orientation found one within budget: the baseline's own first
    // solution, which always exists (optimal is at most 20 moves).
    const { moves } = solve(cube, { maxLength: MAX_LEN, first: true });
    if (moves !== null && cube.clone().apply(moves).isSolved()) {
      found.push({ rot: 0, moves });
    }
  }
  if (found.length === 0) return null;
  found.sort((a, b) => a.moves.length - b.moves.length);
  let best = found[0].moves;
  let bestRot = found[0].rot;
  // One polish round on an orientation: only a strictly shorter solution may
  // replace the best. Each round searches at a new, shorter bound (or on a
  // different orientation), so no round repeats another round's search.
  const polish = (rot) => {
    const rotated = Cube.fromFacelets(rotateStr(facelets, ROTATIONS[rot]));
    if (rotated === null) return false;
    const { moves } = solve(rotated, { maxLength: best.length - 1, nodes: POLISH_NODES, first: false });
    if (moves !== null && moves.length < best.length) {
      const back = mapMovesBack(moves, ROTATIONS[rot]);
      if (cube.clone().apply(back).isSolved()) {
        best = back;
        bestRot = rot;
        return true;
      }
    }
    return false;
  };
  // Round 1: the winning orientation.
  let improved = polish(bestRot);
  // Round 2: the runner-up orientation, when the sweep found one.
  if (found.length > 1 && found[1].rot !== bestRot) {
    if (polish(found[1].rot)) improved = true;
  }
  // Rounds 3-4: while a polish round improved the best, try again on the
  // current best orientation at the new, shorter bound (at most two more
  // rounds, so the node budget per cube stays bounded).
  let extraRounds = 0;
  while (improved && extraRounds < 2) {
    improved = polish(bestRot);
    extraRounds++;
  }
  return best;
}

// ---------------------------------------------------------------- the driver
initTables();
for (const id of readdirSync(I).sort()) {
  let moves = null;
  try {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    moves = solveCube(facelets);
  } catch (err) {
    // An unreadable or malformed instance still gets an answer file (empty,
    // worth no points) so one bad instance cannot lose the other nine.
    process.stderr.write(`${id}: ${err instanceof Error ? err.message : err}\n`);
    moves = null;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  process.stderr.write(`${id}: ${moves === null ? 'no solution' : `${moves.length} moves`}\n`);
}
