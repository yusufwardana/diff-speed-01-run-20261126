// diff-speed: a fast drop-in for makefun-diff 1.0.0.
//
// The answer for one case is makefun-diff's patch of { old, new }, and the
// patch rule is fixed: split both texts into lines, keep the common prefix
// and the common suffix, run Myers's greedy search on what is left (on each
// diagonal keep the path furthest into the old text, deletion wins a tie,
// never step past either text's end, follow every run of equal lines), then
// render hunks with 3 lines of context, merging runs at most 6 kept lines
// apart. This file re-implements that rule from scratch, shaped for speed:
//
//   - Lines are interned to small integers once per case, so every line
//     comparison in the search is one integer compare instead of a string
//     compare, and the prefix/suffix trims are integer compares too.
//   - The search keeps, per edit count d, one Int32Array of the furthest
//     old-line count reached on each diagonal (after following equal lines),
//     and nothing else: no path objects, no linked lists. The edit script
//     is recovered by walking those arrays back from the end, re-applying
//     the same furthest-point rule at every step, so the script it recovers
//     is the same one the greedy search built.
//   - The patch is rendered straight from the recovered runs.
//
// Nothing is kept from one case to the next: the interning map is built
// fresh inside run(), and every case is answered alone.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each keeping its "\n" (the last one without, when the text does not end in one). */
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) lines.push(text.slice(start));
      return lines;
    }
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
}

/**
 * The edit runs of the middle slices a[a0..a1) into b[b0..b1), forward order,
 * as { kind, count } with kind KEEP/DELETE/INSERT. The slices share no common
 * first line and no common last line (the caller trimmed those), so a
 * non-empty middle starts and ends with a DELETE or an INSERT run.
 */
function myersRuns(a, b, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 && m === 0) return [];

  // Vs[d] is the furthest old-line count reached on each diagonal after d
  // edits (diagonal k at index k + d), -1 where no path exists.
  const Vs = [];
  let x = 0;
  while (x < n && x < m && a[a0 + x] === b[b0 + x]) x++;
  const v0 = new Int32Array(1);
  v0[0] = x;
  Vs.push(v0);
  if (x === n && x === m) return [];

  let foundD = -1;
  let foundK = 0;
  search: for (let d = 1; d <= n + m; d++) {
    const V = new Int32Array(2 * d + 1).fill(-1);
    const Vp = Vs[d - 1];
    const base = d - 1;
    for (let k = -d; k <= d; k += 2) {
      // Deletion from diagonal k - 1: one more old line, valid while an old
      // line is left to delete. Insertion from diagonal k + 1: one more new
      // line, valid while a new line is left to insert. The deletion wins
      // when both reach the same old-line count.
      let xDel = -1;
      if (k > -d) {
        const v = Vp[k - 1 + base];
        if (v >= 0 && v < n) xDel = v + 1;
      }
      let xIns = -1;
      if (k < d) {
        const v = Vp[k + 1 + base];
        if (v >= 0 && v - (k + 1) < m) xIns = v;
      }
      if (xDel < 0 && xIns < 0) continue;
      let x0 = xDel >= 0 && (xIns < 0 || xDel >= xIns) ? xDel : xIns;
      let y0 = x0 - k;
      while (x0 < n && y0 < m && a[a0 + x0] === b[b0 + y0]) {
        x0++;
        y0++;
      }
      V[k + d] = x0;
      if (x0 === n && y0 === m) {
        foundD = d;
        foundK = k;
        break search;
      }
    }
    Vs.push(V);
  }
  if (foundD < 0) throw new Error('diff-speed: the search ended without reaching both ends');

  // Walk back from (foundD, foundK): at each level, the step into this
  // diagonal is the deletion or the insertion the forward rule picked, and
  // the kept lines before it are the snake that step landed on.
  const rev = [];
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let d = foundD;
  let k = foundK;
  let cx = n;
  while (d > 0) {
    const Vp = Vs[d - 1];
    const base = d - 1;
    let xDel = -1;
    let xIns = -1;
    let vDel = -1;
    let vIns = -1;
    if (k > -d) {
      vDel = Vp[k - 1 + base];
      if (vDel >= 0 && vDel < n) xDel = vDel + 1;
    }
    if (k < d) {
      vIns = Vp[k + 1 + base];
      if (vIns >= 0 && vIns - (k + 1) < m) xIns = vIns;
    }
    const fromDel = xDel >= 0 && (xIns < 0 || xDel >= xIns);
    pushRev(KEEP, cx - (fromDel ? xDel : xIns));
    pushRev(fromDel ? DELETE : INSERT, 1);
    k = fromDel ? k - 1 : k + 1;
    cx = fromDel ? vDel : vIns;
    d--;
  }
  pushRev(KEEP, cx);
  rev.reverse();
  return rev;
}

/** A patch line: its op, the line, and "%" on a line of its own when the line had no newline. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff's patch of the two texts, from their lines and the full run list. */
function renderPatch(oldLines, newLines, runs) {
  const n = oldLines.length;
  const m = newLines.length;
  const CONTEXT = 3;
  // Group consecutive DELETE/INSERT runs into change runs, each at old line
  // o and new line p with its deleted and inserted counts.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }
  // Hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', oldLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', oldLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', newLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', oldLines[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const n = oldLines.length;
  const m = newLines.length;
  // Intern every line to a small integer, one map for both texts, so equal
  // lines share one id and the search compares integers.
  const ids = new Map();
  const a = new Int32Array(n);
  const b = new Int32Array(m);
  let next = 0;
  for (let i = 0; i < n; i++) {
    const s = oldLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    a[i] = id;
  }
  for (let j = 0; j < m; j++) {
    const s = newLines[j];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    b[j] = id;
  }
  // The common prefix, then the common suffix of what is left.
  let pre = 0;
  while (pre < n && pre < m && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf++;
  const middle = myersRuns(a, b, pre, n - suf, pre, m - suf);
  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  push(KEEP, pre);
  for (const r of middle) push(r.kind, r.count);
  push(KEEP, suf);
  return renderPatch(oldLines, newLines, runs);
}
