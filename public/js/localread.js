// Reads rhythm, parts, ties, repeats, clef, key and time signature of each system
// straight from the page image, on the user's own device: no AI, no server.
// The noteheads (and so the pitches) come from omr.js; this file works out
// stems, beams, flags, dots, rests, accidentals, voices and the rest.
// The result has the same shape the editor and the player already use:
// { staves:[{clef,key}], time, measures:[{ staves:[{upper:[...], lower:[...]|'same'}], bars }] }

import { toGray, binarize, removeStaffLines } from './omr.js';
import { evLen, timeLen } from './score.js';

const R = Math.round;
const EPS = 1e-6;

// ---------- page masks (ink, ink without staff lines, connected pieces) ----------
// only the last page is kept: the label map alone is 4 bytes a pixel
let cache = null;
export function pageMasks(canvas, omr, pre) {
  const hit = cache?.canvas === canvas ? cache.m : null;
  if (hit && hit.W === canvas.width && hit.H === canvas.height) return hit;
  const W = canvas.width, H = canvas.height;
  let B, C;
  if (pre?.B && pre?.C && pre.B.length === W * H) { B = pre.B; C = pre.C; }
  else { B = binarize(toGray(canvas)).B; C = removeStaffLines(B, W, H, omr.staves); }
  const m = { B, C, W, H, ...label(C, W, H) };
  cache = { canvas, m };
  return m;
}

// 8-connected labelling of a mask
function label(M, W, H) {
  const lab = new Int32Array(W * H);
  const comps = [null];
  const stack = [];
  for (let i = 0; i < W * H; i++) {
    if (!M[i] || lab[i]) continue;
    const id = comps.length;
    const c = { id, x0: 1e9, y0: 1e9, x1: -1, y1: -1, n: 0 };
    lab[i] = id; stack.push(i);
    while (stack.length) {
      const p = stack.pop();
      const x = p % W, y = (p - x) / W;
      c.n++;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const q = yy * W + xx;
          if (M[q] && !lab[q]) { lab[q] = id; stack.push(q); }
        }
      }
    }
    c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1;
    comps.push(c);
  }
  return { lab, comps };
}

// quarter-note length -> {d, dot}
function durOf(q) {
  const table = [[6, '1', 1], [4, '1', 0], [3, '2', 1], [2, '2', 0], [1.5, '4', 1], [1, '4', 0], [0.75, '8', 1], [0.5, '8', 0], [0.375, '16', 1], [0.25, '16', 0], [0.125, '32', 0]];
  for (const [len, d, dot] of table) if (Math.abs(q - len) < EPS) return dot ? { d, dot: 1 } : { d };
  return null;
}

// ---------- one system ----------
export function readSystemLocal(mk, omr, sysIdx, ctx = null, opts = {}) {
  const { B, C, W, H, lab, comps } = mk;
  const sp = omr.sp;
  const staffIds = omr.systems[sysIdx];
  const staves = staffIds.map(i => omr.staves[i]);
  const inB = (x, y) => x >= 0 && y >= 0 && x < W && y < H && B[y * W + x] === 1;
  const inC = (x, y) => x >= 0 && y >= 0 && x < W && y < H && C[y * W + x] === 1;
  const bars = omr.barlines.filter(b => b.system === sysIdx).sort((a, b) => a.x - b.x);
  const nearBar = (x, tol) => bars.some(b => x >= b.a - tol && x <= b.b + tol);
  const sysX0 = Math.min(...staves.map(s => s.x0)), sysX1 = Math.max(...staves.map(s => s.x1));
  const heads = omr.heads.filter(h => staffIds.includes(h.staff) && !(opts.ignored && opts.ignored.has(h.id)));
  const notNotes = [];

  // vertical ink run from (x, y) going dir (+1 down, -1 up), bridging 1-pixel gaps
  const vrun = (x, y, dir) => {
    let L = 0, gap = 0, yy = R(y);
    while (yy >= 0 && yy < H) {
      if (inB(x, yy)) { L += gap + 1; gap = 0; } else if (++gap > 1) break;
      yy += dir;
    }
    return L;
  };
  const compAt = (x, y) => (x >= 0 && y >= 0 && x < W && y < H) ? lab[y * W + x] : 0;
  // a glyph is one component, or several merged ones (staff-line removal can cut a sign in two)
  const owns = (c, i) => c.ids ? c.ids.has(lab[i]) : lab[i] === c.id;
  const mergeGlyph = (list) => {
    const g = { id: list[0].id, ids: new Set(list.map(c => c.id)), x0: Math.min(...list.map(c => c.x0)), y0: Math.min(...list.map(c => c.y0)), x1: Math.max(...list.map(c => c.x1)), y1: Math.max(...list.map(c => c.y1)), n: list.reduce((a, c) => a + c.n, 0), parts: list };
    g.w = g.x1 - g.x0 + 1; g.h = g.y1 - g.y0 + 1;
    return g;
  };
  // pieces overlapping in x (and close in y) that together are no wider than one accidental
  const clusterSigns = (list) => {
    const out = [];
    for (const c of list.slice().sort((a, b) => a.x0 - b.x0)) {
      const g = out[out.length - 1];
      if (g && c.x0 <= g.x1 + 2 && Math.max(g.x1, c.x1) - Math.min(g.x0, c.x0) + 1 <= 1.4 * sp && c.y0 < g.y1 + 0.6 * sp && c.y1 > g.y0 - 0.6 * sp) out[out.length - 1] = mergeGlyph([...(g.parts || [g]), c]);
      else out.push(c);
    }
    return out;
  };
  const headComps = new Set(), realHeadComps = new Set();
  for (const h of heads) {
    const id = compAt(R(h.x), R(h.y));
    if (!id) continue;
    headComps.add(id);
    if (h.stem !== 'none' || h.kind === 'hollow') realHeadComps.add(id);
  }

  // ---- header of each staff: clef, key signature, time signature ----
  const firstBar = bars.find(b => !b.systemStart && b.x > sysX0 + 2 * sp);
  const header = staves.map((s, k) => readHeader(s, k));

  function readHeader(s, k) {
    const sh = heads.filter(h => h.staff === staffIds[k]);
    // a filled head without a stem can be a piece of a time signature digit: it does not end the header
    let limit = Math.min(firstBar ? firstBar.a : sysX1, ...sh.filter(h => h.stem !== 'none' || h.kind === 'hollow').map(h => h.x0 - 0.3 * sp));
    const startBar = bars.find(b => b.systemStart);
    const xStart = startBar ? startBar.b + 1 : s.x0;
    const cand = [];
    for (let i = 1; i < comps.length; i++) {
      const c = comps[i];
      if (c.x0 < xStart || c.x0 >= limit || c.n < 0.05 * sp * sp) continue;
      if (c.y1 < s.top - 4.5 * sp || c.y0 > s.bottom + 4 * sp) continue;
      if (c.h > 12 * sp) continue;
      cand.push(c);
    }
    cand.sort((a, b) => a.x0 - b.x0);
    const out = { clef: null, key: 0, time: null, end: xStart, items: [] };
    // clef: the tallest piece near the start
    const clefC = cand.filter(c => c.x0 < xStart + 3 * sp && c.h > 2.6 * sp && c.y0 < s.bottom && c.y1 > s.top).sort((a, b) => b.h - a.h)[0];
    let x = xStart;
    if (clefC) {
      const top = (s.top - clefC.y0) / sp, bot = (clefC.y1 - s.bottom) / sp;
      out.ext = { top, bot };
      let clef;
      if (top > 0.7 && bot > 0.4) {
        // a small 8 under the G clef: treble clef sung an octave lower (tenor)
        const below = cand.find(c => c !== clefC && c.y0 > s.bottom + 0.3 * sp && c.y0 < clefC.y1 + 1.2 * sp &&
          Math.abs((c.x0 + c.x1) / 2 - (clefC.x0 + clefC.x1) / 2) < 0.9 * sp && c.h > 0.5 * sp && c.h < 1.8 * sp && c.w < 1.4 * sp);
        const merged8 = !below && bot > 2.0 && bot - top > 0.5;
        clef = below || merged8 ? 'G8' : 'G';
        if (below) out.items.push(below);
      } else {
        // bass clef: two dots right of it, either side of the fourth line
        const dots = cand.filter(c => c !== clefC && c.x0 >= clefC.x1 - 0.6 * sp && c.x0 <= clefC.x1 + 1.2 * sp && c.w < 0.7 * sp && c.h < 0.7 * sp && Math.abs((c.y0 + c.y1) / 2 - s.lines[1]) < 0.8 * sp);
        const fDots = dots.some(c => (c.y0 + c.y1) / 2 < s.lines[1]) && dots.some(c => (c.y0 + c.y1) / 2 > s.lines[1]);
        if (fDots || (Math.abs(top) <= 0.7 && bot < -0.25)) clef = 'F';
        else if (top > 0.6 && bot < 0.2) clef = 'C4';
        else if (Math.abs(top) <= 0.6 && Math.abs(bot) <= 0.6) clef = 'C3';
        else clef = 'G';
      }
      out.clef = clef;
      out.items.push(clefC);
      x = clefC.x1;
      // F clef dots and other bits that overlap the clef horizontally
      for (const c of cand) if (c !== clefC && c.x0 <= clefC.x1 + 0.6 * sp && c.x1 <= clefC.x1 + 1.2 * sp && c.h < 0.8 * sp && c.y0 >= s.top - sp && c.y1 <= s.bottom + sp) { out.items.push(c); x = Math.max(x, c.x1); }
    }
    // key signature: a row of sharps or flats
    let sharps = 0, flats = 0;
    const rest = clusterSigns(cand.filter(c => c.x0 > x && !out.items.includes(c)));
    let i = 0;
    for (; i < rest.length; i++) {
      const c = rest[i];
      if (c.x0 - x > 2.5 * sp && (sharps || flats)) break;
      if (c.h < 0.5 * sp && c.w < 0.6 * sp) continue;            // specks
      const kind = accShape(c);
      if (!kind || kind === 'n') break;
      if (c.y0 < s.top - 2 * sp || c.y1 > s.bottom + 2 * sp) break;
      if (kind === '#') { if (flats) break; sharps++; } else { if (sharps) break; flats++; }
      out.items.push(...(c.parts || [c]));
      x = c.x1;
    }
    out.key = sharps ? sharps : -flats;
    // time signature: digits stacked in the two halves of the staff (or one C sign)
    const mid = s.lines[2];
    const ts = rest.slice(i).flatMap(c => c.parts || [c]).filter(c => c.x0 > x && c.x0 - x < 3.5 * sp && c.y0 > s.top - 0.6 * sp && c.y1 < s.bottom + 0.6 * sp && c.h > 0.9 * sp && c.w < 3 * sp && !realHeadComps.has(c.id)).sort((a, b) => a.x0 - b.x0);
    const both = ts[0] && ts[0].y0 < mid - 1.2 * sp && ts[0].y1 > mid + 1.2 * sp && ts[0].h > 3.2 * sp ? ts[0] : null;
    if (both) {
      // the two digits touch: read each half on its own
      const group = ts.filter(c => c.x0 < both.x1 + 0.4 * sp);
      const g = group.length > 1 ? mergeGlyph(group) : both;
      out.time = { num: [holes(g, g.y0, R(mid) - 1)], den: [holes(g, R(mid) + 1, g.y1)] };
      out.items.push(...group); x = Math.max(x, g.x1);
    } else if (ts.length) {
      const first = ts[0];
      const group = ts.filter(c => c.x0 < first.x1 + 0.4 * sp && c.x1 > first.x0 - 1.6 * sp);
      const upper = group.filter(c => (c.y0 + c.y1) / 2 < mid), lower = group.filter(c => (c.y0 + c.y1) / 2 >= mid);
      const okUpper = upper.length && upper.every(c => c.y0 > s.top - 0.6 * sp && c.y1 < mid + 0.5 * sp) && Math.max(...upper.map(c => c.y1)) - Math.min(...upper.map(c => c.y0)) > 1.4 * sp;
      const okLower = lower.length && lower.every(c => c.y0 > mid - 0.5 * sp && c.y1 < s.bottom + 0.6 * sp) && Math.max(...lower.map(c => c.y1)) - Math.min(...lower.map(c => c.y0)) > 1.4 * sp;
      if (okUpper && okLower) {
        const ug = upper.length > 1 ? clusterDigits(upper) : upper, lg = lower.length > 1 ? clusterDigits(lower) : lower;
        out.time = { num: ug.map(c => holes(c)), den: lg.map(c => holes(c)) };
        for (const c of group) { out.items.push(c); x = Math.max(x, c.x1); }
      } else if (group.length === 1 && first.y0 < mid - 0.5 * sp && first.y1 > mid + 0.5 * sp && first.h > 1.6 * sp && first.h < 3.2 * sp && first.w > 1.1 * sp && first.w < 2 * sp && !accShape(first) && first.x0 - x < 1.8 * sp) {
        out.time = { common: true };
        out.items.push(first); x = Math.max(x, first.x1);
      }
    }
    out.end = x + 0.2 * sp;
    return out;
  }

  // pieces of digits overlapping in x belong to one digit
  function clusterDigits(list) {
    const out = [];
    for (const c of list.slice().sort((a, b) => a.x0 - b.x0)) {
      const g = out[out.length - 1];
      if (g && c.x0 <= g.x1 - 1) out[out.length - 1] = mergeGlyph([...(g.parts || [g]), c]); else out.push(c);
    }
    return out;
  }

  // number of enclosed white areas in a component (digit shapes)
  function holes(c, ya = c.y0, yb = c.y1) {
    const w = c.w + 2, h = c.h + 2;
    const M = new Uint8Array(w * h);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (y + c.y0 >= ya && y + c.y0 <= yb && owns(c, (y + c.y0) * W + x + c.x0)) M[(y + 1) * w + x + 1] = 1;
    const seen = new Uint8Array(w * h);
    const st = [0]; seen[0] = 1;
    while (st.length) {
      const p = st.pop(), x = p % w, y = (p - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (!M[q] && !seen[q]) { seen[q] = 1; st.push(q); }
      }
    }
    let n = 0;
    for (let p = 0; p < w * h; p++) {
      if (M[p] || seen[p]) continue;
      let size = 0;
      const s2 = [p]; seen[p] = 1;
      while (s2.length) {
        const q = s2.pop(), x = q % w, y = (q - x) / w; size++;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const r = yy * w + xx;
          if (!M[r] && !seen[r]) { seen[r] = 1; s2.push(r); }
        }
      }
      if (size >= 0.02 * sp * sp) n++;
    }
    return n;
  }

  // sharp '#', flat 'b', natural 'n' or null, from the vertical strokes of a component
  function accShape(c) {
    const w = c.w, h = c.h;
    if (h < 1.5 * sp || h > 3.8 * sp || w < 0.35 * sp || w > 1.5 * sp) return null;
    const runs = [];
    for (let x = c.x0; x <= c.x1; x++) {
      let best = 0, bt = 0, run = 0, rt = 0;
      for (let y = c.y0; y <= c.y1 + 1; y++) {
        if (y <= c.y1 && owns(c, y * W + x)) { if (!run) rt = y; run++; if (run > best) { best = run; bt = rt; } }
        else run = 0;
      }
      runs.push({ x, len: best, top: bt, bot: bt + best - 1 });
    }
    const strokes = [];
    for (const r of runs) {
      if (r.len < 0.6 * h) continue;
      const s = strokes[strokes.length - 1];
      if (s && r.x - s.x1 <= 1) { s.x1 = r.x; if (r.len > s.len) Object.assign(s, { len: r.len, top: r.top, bot: r.bot }); }
      else strokes.push({ x0: r.x, x1: r.x, len: r.len, top: r.top, bot: r.bot });
    }
    if (strokes.length === 1) {
      const s = strokes[0];
      if (s.x0 - c.x0 > 0.35 * w || s.x1 - s.x0 > 0.3 * sp) return null;
      let up = 0, down = 0;
      for (let x = s.x1 + 1; x <= c.x1; x++) for (let y = c.y0; y <= c.y1; y++) if (owns(c, y * W + x)) (y < c.y0 + 0.45 * h ? up++ : down++);
      return down > 0.1 * sp * sp && down > 2.5 * up ? 'b' : null;
    }
    if (strokes.length === 2) {
      const [a, b] = strokes;
      if (b.x0 - a.x1 < 0.15 * sp || b.x0 - a.x1 > 0.9 * sp) return null;
      if (a.top < b.top - 0.35 * sp && b.bot > a.bot + 0.35 * sp) return 'n';
      return '#';
    }
    return null;
  }

  const headerEnd = Math.max(...header.map(hd => hd.end));
  // heads inside the header are parts of clef / key / time glyphs
  const live = [];
  for (const h of heads) {
    if (h.x < headerEnd) { notNotes.push(h.id); continue; }
    live.push(h);
  }

  // ---- stems ----
  // A stem is a vertical line at the left or right edge of its heads. Each head
  // proposes the best column at both edges; heads proposing the same line share it.
  // Its direction is the side on which it reaches well past the outermost head.
  const lines = [];
  for (const h of live) {
    for (const [a, b] of [[h.x1 - 0.5 * sp, h.x1 + 0.3 * sp], [h.x0 - 0.3 * sp, h.x0 + 0.5 * sp]]) {
      let best = null;
      for (let x = R(a); x <= R(b); x++) {
        if (nearBar(x, 2)) continue;
        let top = Infinity, bot = -Infinity;
        for (let y = R(h.y - 0.35 * sp); y <= R(h.y + 0.35 * sp); y++) {
          if (!inB(x, y)) continue;
          top = Math.min(top, y - vrun(x, y, -1) + 1);
          bot = Math.max(bot, y + vrun(x, y, 1) - 1);
        }
        if (top === Infinity) continue;
        if (!best || bot - top > best.bot - best.top) best = { x, top, bot };
      }
      if (!best || best.bot - best.top < 2.6 * sp) continue;
      let ln = lines.find(l => l.staff === h.staff && Math.abs(l.x - best.x) <= 3 && l.top < best.bot && l.bot > best.top);
      if (!ln) { ln = { x: best.x, top: best.top, bot: best.bot, staff: h.staff, heads: [] }; lines.push(ln); }
      ln.top = Math.min(ln.top, best.top); ln.bot = Math.max(ln.bot, best.bot);
      if (!ln.heads.includes(h)) ln.heads.push(h);
    }
  }
  const stems = [];
  for (const ln of lines) {
    const ys = ln.heads.map(h => h.y);
    const upExt = Math.min(...ys) - ln.top, dnExt = ln.bot - Math.max(...ys);
    if (upExt >= 2.2 * sp) stems.push({ dir: 'up', x: ln.x, tip: ln.top, staff: ln.staff, heads: ln.heads.slice() });
    if (dnExt >= 2.2 * sp) stems.push({ dir: 'down', x: ln.x, tip: ln.bot, staff: ln.staff, heads: ln.heads.slice() });
  }
  // never write to the heads themselves: they belong to the saved page
  const stOf = new Map(live.map(h => [h, stems.filter(st => st.heads.includes(h))]));

  // thick runs in one column near a stem tip: beams or flags
  const runsNear = (x, tip, dir) => {
    const sg = dir === 'up' ? 1 : -1;
    let cnt = 0, run = 0;
    for (let k = R(-0.35 * sp); k <= R(1.95 * sp); k++) {
      const y = R(tip + sg * k);
      if (inC(x, y)) run++;
      else { if (run >= 0.26 * sp) cnt++; run = 0; }
    }
    if (run >= 0.26 * sp) cnt++;
    return cnt;
  };
  function beamCount(st) {
    let best = 0;
    for (const side of [-1, 1]) {
      const vals = [0.5, 0.7].map(d => runsNear(R(st.x + side * d * sp), st.tip, st.dir));
      best = Math.max(best, Math.min(...vals), side === 1 ? Math.max(...vals) : 0);
    }
    return best;
  }

  // dots right of a head (augmentation dots); not repeat dots
  function hasDot(h) {
    const x0 = h.x1 + 0.05 * sp, x1 = h.x1 + 1.7 * sp, y0 = h.y - 0.85 * sp, y1 = h.y + 0.6 * sp;
    const seen = new Set();
    for (let y = R(y0); y <= R(y1); y++) for (let x = R(x0); x <= R(x1); x++) {
      const id = compAt(x, y);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const c = comps[id];
      if (c.w < 0.2 * sp || c.h < 0.2 * sp || c.w > 0.7 * sp || c.h > 0.7 * sp) continue;
      if (Math.abs(c.w - c.h) > 0.3 * sp || c.n < 0.55 * c.w * c.h) continue;
      if (c.x0 < x0 - 1 || c.x1 > x1 + 1 || c.y0 < y0 - 2 || c.y1 > y1 + 2) continue;
      // a real dot stands free even with the staff lines; a piece of a tie touches one
      let touch = 0;
      for (let xx = c.x0 - 1; xx <= c.x1 + 1; xx++) { if (inB(xx, c.y0 - 1)) touch++; if (inB(xx, c.y1 + 1)) touch++; }
      for (let yy = c.y0; yy <= c.y1; yy++) { if (inB(c.x0 - 1, yy)) touch++; if (inB(c.x1 + 1, yy)) touch++; }
      if (touch > 2) continue;
      const cx = (c.x0 + c.x1) / 2;
      if (bars.some(b => b.repeatEnd && b.a - cx > 0 && b.a - cx < 1.3 * sp)) continue;
      if (bars.some(b => b.repeatStart && cx - b.b > 0 && cx - b.b < 1.3 * sp)) continue;
      return true;
    }
    return false;
  }

  // ---- groups of heads that sound together on one stem ----
  const groups = [];
  for (const st of stems) {
    const hs = [...new Set(st.heads)].sort((a, b) => a.y - b.y);
    groups.push({ dir: st.dir, stem: st, heads: hs, staff: st.staff, x: hs.reduce((a, h) => a + h.x, 0) / hs.length });
  }
  const loose = live.filter(h => !stOf.get(h).length).sort((a, b) => a.x - b.x);
  for (const h of loose) {
    const g = groups.find(g => g.dir === 'none' && g.staff === h.staff && Math.abs(g.x - h.x) < 0.6 * sp);
    if (g) { g.heads.push(h); g.heads.sort((a, b) => a.y - b.y); }
    else groups.push({ dir: 'none', stem: null, heads: [h], staff: h.staff, x: h.x });
  }
  for (const g of groups) {
    const hollow = g.heads.some(h => h.kind === 'hollow');
    let q;
    if (hollow) q = g.dir === 'none' ? 4 : 2;
    else if (g.dir === 'none') q = 1;
    else q = [1, 0.5, 0.25, 0.125, 0.0625][Math.min(4, beamCount(g.stem))];
    g.beams = g.stem && !hollow ? beamCount(g.stem) : 0;
    const dots = g.heads.some(h => hasDot(h));
    g.q = dots ? q * 1.5 : q;
    g.dot = dots;
    g.base = q;
  }

  // ---- triplets: a "3" over or under three equal notes ----
  const tupComps = new Set();
  function isThree(c, s) {
    if (c.h < 0.8 * sp || c.h > 2.0 * sp || c.w < 0.55 * sp || c.w > 1.5 * sp || c.h < 1.05 * c.w) return false;
    if (holes(c) > 0) return false;
    // a number touching a staff line lost the part lying on it: put the line rows back
    const onLine = (y) => s.lines.some(ly => Math.abs(y - ly) <= (s.thick || 2) / 2 + 1);
    let ya = c.y0, yb = c.y1;
    const inkRow = (y) => { for (let x = c.x0; x <= c.x1; x++) if (inB(x, y)) return true; return false; };
    while (onLine(yb + 1) && inkRow(yb + 1) && yb - c.y1 < sp / 2) yb++;
    while (onLine(ya - 1) && inkRow(ya - 1) && c.y0 - ya < sp / 2) ya--;
    const h = yb - ya + 1;
    if (h > 2.0 * sp || h < 1.05 * c.w) return false;
    const lx = [], rx = [];
    for (let y = ya; y <= yb; y++) {
      const line = onLine(y);
      let a = -1, b = -1;
      for (let x = c.x0; x <= c.x1; x++) if (line ? inB(x, y) : lab[y * W + x] === c.id) { if (a < 0) a = x; b = x; }
      lx.push(a < 0 ? 1 : (a - c.x0) / c.w); rx.push(b < 0 ? 0 : (b - c.x0 + 1) / c.w);
    }
    const rows = (f0, f1) => { const o = []; for (let i = R(f0 * (h - 1)); i <= R(f1 * (h - 1)); i++) o.push(i); return o; };
    // the right side is closed all the way down, the left side is open above and below
    // the middle arm, and the top and bottom arms reach back to the left
    const body = rows(0.1, 0.9);
    if (body.filter(i => rx[i] >= 0.65).length < 0.85 * body.length) return false;
    if (!rows(0.15, 0.5).some(i => lx[i] >= 0.4) || !rows(0.5, 0.85).some(i => lx[i] >= 0.4)) return false;
    if (!rows(0, 0.3).some(i => lx[i] <= 0.35) || !rows(0.7, 1).some(i => lx[i] <= 0.35)) return false;
    // the bottom is a wide curve (not the foot of a 7), and the right side bulges out
    // again below its waist
    if (!rows(0.75, 1).some(i => rx[i] - lx[i] >= 0.5)) return false;
    return Math.max(...rows(0.6, 0.9).map(i => rx[i])) >= Math.min(...rows(0.35, 0.6).map(i => rx[i])) + 0.04;
  }
  staves.forEach((s, k) => {
    const si = staffIds[k];
    const gs = groups.filter(g => g.staff === si && g.stem && !g.heads.some(h => h.kind === 'hollow')).sort((a, b) => a.x - b.x);
    for (let i = 1; i < comps.length; i++) {
      const c = comps[i];
      if (c.x0 < headerEnd || headComps.has(c.id)) continue;
      const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
      if (cy < s.top - 5 * sp || cy > s.bottom + 5 * sp || !isThree(c, s)) continue;
      // the middle one of three equal notes in one part stands under (or over) the number
      const near = gs.filter(g => Math.abs(g.x - cx) < 1.3 * sp).sort((a, b) => Math.abs(a.x - cx) - Math.abs(b.x - cx))[0];
      if (!near) continue;
      const line = gs.filter(g => g.dir === near.dir);
      const m = line.indexOf(near);
      if (m < 1 || m > line.length - 2) continue;
      const trio = line.slice(m - 1, m + 2);
      if (trio.some(g => g.base !== near.base || g.dot || g.tup) || trio[2].x - trio[0].x > 16 * sp) continue;
      if (Math.abs(cx - (trio[0].x + trio[2].x) / 2) > 0.25 * (trio[2].x - trio[0].x) + sp) continue;
      if (bars.some(b => b.a > trio[0].x && b.a < trio[2].x)) continue;
      // close to them: not a verse number or a chord name
      const ys = trio.flatMap(g => [...g.heads.map(h => h.y), g.stem.tip]);
      if (cy < Math.min(...ys) - 3.2 * sp || cy > Math.max(...ys) + 3.2 * sp) continue;
      for (const g of trio) g.tup = true;
      tupComps.add(c.id);
    }
  });
  // three eighths beamed on their own may be a triplet whose "3" touches the beam:
  // they are marked here, and settleTime() makes them triplets if the measure needs it
  const linked = (a, b) => {
    for (const t of [0.3, 0.5, 0.7]) {
      const x = R(a.stem.x + t * (b.stem.x - a.stem.x)), y = R(a.stem.tip + t * (b.stem.tip - a.stem.tip));
      let hit = false;
      for (let d = -R(0.6 * sp); d <= R(0.6 * sp) && !hit; d++) { let n = 0; while (n < sp && inC(x, y + d + n)) n++; if (n >= 0.3 * sp) hit = true; }
      if (!hit) return false;
    }
    return true;
  };
  let runId = 0;
  staves.forEach((s, k) => {
    for (const dir of ['up', 'down']) {
      const all = groups.filter(g => g.staff === staffIds[k] && g.dir === dir && g.stem && g.x > headerEnd).sort((a, b) => a.x - b.x);
      let run = [];
      const flush = () => {
        if (run.length === 3 && run.every(g => g.base === 0.5 && !g.dot && !g.tup)) { runId++; for (const g of run) g.cand3 = `${sysIdx}.${runId}`; }
        run = [];
      };
      for (const g of all) {
        const last = run[run.length - 1];
        if (last && !(linked(last, g) && !bars.some(b => b.a > last.x && b.a < g.x))) flush();
        run.push(g);
      }
      flush();
    }
  });

  // ---- printed accidentals in front of heads ----
  const accOf = new Map();
  for (const h of live) {
    const seen = new Set(), pieces = [];
    for (let y = R(h.y - 1.8 * sp); y <= R(h.y + 1.8 * sp); y += 2) for (let x = R(h.x0 - 2.6 * sp); x <= R(h.x0 - 0.05 * sp); x += 2) {
      const id = compAt(x, y);
      if (!id || seen.has(id) || headComps.has(id) || tupComps.has(id)) continue;
      seen.add(id);
      const c = comps[id];
      if (c.x0 < headerEnd || c.x1 > h.x0 + 0.15 * sp || c.x0 < h.x0 - 3.2 * sp || c.h > 4 * sp) continue;
      pieces.push(c);
    }
    let best = null;
    for (const c of clusterSigns(pieces)) {
      const kind = accShape(c);
      if (!kind) continue;
      const anchor = kind === 'b' ? c.y1 - 0.45 * sp : (c.y0 + c.y1) / 2;
      const d = Math.abs(anchor - h.y);
      if (d < 0.55 * sp && (!best || d < best.d)) best = { kind, d, c };
    }
    if (best) {
      // the same sign must not be claimed by a head that fits it better
      const rival = live.find(o => o !== h && o.staff === h.staff && o.x0 > best.c.x1 - 0.2 * sp && o.x0 - best.c.x1 < 2.6 * sp &&
        Math.abs((best.kind === 'b' ? best.c.y1 - 0.45 * sp : (best.c.y0 + best.c.y1) / 2) - o.y) < best.d - 0.1 * sp);
      if (!rival) accOf.set(h.id, best.kind);
    }
  }
  const accComps = new Set();

  // ---- rests ----
  const rests = [];
  staves.forEach((s, k) => {
    const si = staffIds[k];
    for (let i = 1; i < comps.length; i++) {
      const c = comps[i];
      if (c.x0 < headerEnd || c.x1 > sysX1 - 0.3 * sp) continue;
      const cy = (c.y0 + c.y1) / 2;
      if (cy < s.top - 1.2 * sp || cy > s.bottom + 1.2 * sp) continue;
      if (c.h < 0.28 * sp || c.h > 3.8 * sp || c.w < 0.45 * sp || c.w > 1.9 * sp) continue;
      if (headComps.has(c.id) || tupComps.has(c.id)) continue;
      if (bars.some(b => c.x1 > b.a - 0.4 * sp && c.x0 < b.b + 0.4 * sp)) continue;
      if (live.some(h => h.x1 > c.x0 - 0.5 * sp && h.x0 < c.x1 + 0.5 * sp && h.y + 0.5 * sp > c.y0 && h.y - 0.5 * sp < c.y1)) continue;
      if (stems.some(st => st.x >= c.x0 - 1 && st.x <= c.x1 + 1 && Math.min(st.tip, ...st.heads.map(h => h.y)) < c.y0 && Math.max(st.tip, ...st.heads.map(h => h.y)) > c.y1)) continue;
      if (accShape(c)) continue;
      const fill = c.n / (c.w * c.h);
      let kind = null;
      if (fill > 0.72 && c.w > 1.5 * c.h && c.h < 0.8 * sp && c.w < 1.8 * sp) {
        // block: hangs from a line (whole rest) or sits on one (half rest)
        const lines = [...s.lines];
        for (let l = 1; l <= 3; l++) { lines.push(s.top - l * sp); lines.push(s.bottom + l * sp); }
        const dTop = Math.min(...lines.map(ly => Math.abs(ly - c.y0))), dBot = Math.min(...lines.map(ly => Math.abs(ly - c.y1)));
        kind = dTop < dBot ? 'whole' : 'half';
      } else if (c.h >= 1.1 * sp && c.h < 2.3 * sp && c.w <= 1.4 * sp && fill < 0.7) {
        // eighth rest: a blob at the top left and a slanted stroke
        let left = 0, right = 0;
        const mx = (c.x0 + c.x1) / 2;
        for (let y = c.y0; y < c.y0 + 0.4 * c.h; y++) for (let x = c.x0; x <= c.x1; x++) if (lab[y * W + x] === c.id) (x < mx ? left++ : right++);
        if (left > 0.6 * right) kind = 'eighth';
      } else if (c.h >= 2.3 * sp && c.w <= 1.5 * sp && fill < 0.7) {
        // a sixteenth rest is wider and lighter than the zig-zag of a quarter rest
        kind = c.w >= 1.25 * sp && fill < 0.37 && blobCount(c) >= 2 ? 'sixteenth' : 'quarter';
      }
      if (!kind) continue;
      if (c.w / c.h > 2.6 && kind !== 'whole' && kind !== 'half') continue;
      const q = { whole: 4, half: 2, quarter: 1, eighth: 0.5, sixteenth: 0.25 }[kind];
      rests.push({ rest: true, kind, staff: si, x: (c.x0 + c.x1) / 2, y: cy, q, c, blobs: blobCount(c) });
    }
  });
  for (const r of rests) r.dot = hasDot({ x1: r.c.x1, y: r.y }) && r.kind !== 'whole';
  for (const r of rests) if (r.dot) r.q *= 1.5;

  // blobs on the left side of a slanted rest stroke (16th rest has two)
  function blobCount(c) {
    let n = 0, inBlob = false;
    for (let y = c.y0; y <= c.y1; y++) {
      let wRow = 0;
      for (let x = c.x0; x <= c.x1; x++) if (lab[y * W + x] === c.id) wRow++;
      const fat = wRow > 0.45 * sp;
      if (fat && !inBlob) n++;
      inBlob = fat;
    }
    return n;
  }

  // ---- measures between barlines ----
  const cuts = [sysX0, ...bars.filter(b => !b.systemStart).map(b => b.x), sysX1 + 1];
  const segs = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1];
    if (b - a < 0.8 * sp) continue;
    const startBar = bars.find(bl => bl.x === a && !bl.systemStart) || (i === 0 ? bars.find(bl => bl.systemStart) : null);
    const endBar = bars.find(bl => bl.x === b);
    segs.push({ a, b, startBar, endBar });
  }

  // ---- voltas (1st / 2nd ending brackets above the top staff) ----
  const voltas = findVoltas();
  function findVoltas() {
    const s = staves[0];
    const out = [];
    const yA = Math.max(0, R(s.top - 7.5 * sp)), yB = R(s.top - 1.2 * sp);
    for (let y = yA; y <= yB; y++) {
      let run = 0;
      for (let x = sysX0; x <= sysX1 + 1; x++) {
        if (x <= sysX1 && inB(x, y)) { run++; continue; }
        if (run >= 4 * sp) {
          const xa = x - run, xb = x - 1;
          // thin: little ink just above and below along the run
          let thick = 0;
          for (let xx = xa; xx <= xb; xx += 3) if (inB(xx, y - R(0.3 * sp)) || inB(xx, y + R(0.3 * sp))) thick++;
          if (thick < 0.25 * (xb - xa) / 3 && !out.some(o => Math.abs(o.y - y) < 0.5 * sp && o.xa < xb && o.xb > xa)) {
            const hook = (xx) => { let best = 0; for (let d = -2; d <= 2; d++) best = Math.max(best, vrun(xx + d, y, 1)); return best >= 0.9 * sp; };
            out.push({ y, xa, xb, left: hook(xa + 1), right: hook(xb - 1) });
          }
        }
        run = 0;
      }
    }
    return out.sort((a, b) => a.xa - b.xa);
  }
  let lastVolta = ctx?.volta || 0;
  for (const v of voltas) {
    const afterRepeat = bars.some(b => b.repeatEnd && v.xa - b.b > -0.5 * sp && v.xa - b.b < 2 * sp);
    v.n = afterRepeat ? 2 : (!v.left && v.xa < sysX0 + 4 * sp && lastVolta ? lastVolta : (lastVolta === 1 && !afterRepeat && voltas.indexOf(v) > 0 ? 2 : 1));
    lastVolta = v.right ? 0 : v.n;
  }

  // ---- per staff, per measure: slots in time order and the two parts ----
  const measures = [];
  for (const sg of segs) {
    const lo = Math.max(sg.a, headerEnd);
    const inSeg = (x) => x > lo && x < sg.b;
    const any = groups.some(g => inSeg(g.x)) || rests.some(r => inSeg(r.x));
    if (!any) continue;
    const m = { staves: [], bars: {} };
    if (sg.startBar?.repeatStart) m.bars.repeatStart = true;
    if (sg.endBar?.repeatEnd) m.bars.repeatEnd = true;
    if (sg.endBar && !sg.endBar.repeatStart && !sg.endBar.repeatEnd) {
      if (sg.endBar.kind === 'heavy-double' || sg.endBar.kind === 'heavy') m.bars.end = 'final';
      else if (sg.endBar.kind === 'double') m.bars.end = 'double';
    } else if (sg.endBar?.repeatEnd && (sg.endBar.kind === 'heavy-double') && sg.endBar.x > sysX1 - 2 * sp && !sg.endBar.repeatStart && opts.lastSystem) m.bars.end = 'final';
    const mid = (sg.a + sg.b) / 2;
    const v = voltas.find(v => v.xa - 0.5 * sp < mid && v.xb + 0.5 * sp > mid && Math.min(v.xb, sg.b) - Math.max(v.xa, sg.a) > 0.4 * (sg.b - sg.a));
    if (v) m.bars.volta = v.n;
    m._seg = sg;
    staffIds.forEach((si) => {
      const items = [
        ...groups.filter(g => g.staff === si && inSeg(g.x)),
        ...rests.filter(r => r.staff === si && inSeg(r.x)),
      ].sort((a, b) => a.x - b.x);
      m.staves.push(assemble(items));
    });
    measures.push(m);
  }

  function assemble(items) {
    // slots: things that start together
    const slots = [];
    for (const it of items) {
      const s = slots[slots.length - 1];
      const tol = s && !it.rest && s.items.some(o => !o.rest && o.dir !== 'none' && it.dir !== 'none' && o.dir !== it.dir) ? 1.5 * sp : 0.8 * sp;
      if (s && Math.abs(it.x - s.x) <= tol) s.items.push(it); else slots.push({ x: it.x, items: [it] });
    }
    const U = [], L = [];
    let tU = 0, tL = 0;
    const ev = (hs, g) => {
      const e = { n: hs.map(h => h.id), ...durOf(g.base) };
      if (g.dot) e.dot = 1;
      if (g.tup) e.tup = [3, 2];
      else if (g.cand3) e._cand3 = g.cand3;
      if (!e.d) Object.assign(e, { d: '4' });
      const acc = {};
      for (const h of hs) if (accOf.has(h.id)) acc[h.id] = accOf.get(h.id);
      if (Object.keys(acc).length) e.acc = acc;
      e._heads = hs;
      return e;
    };
    const restEv = (r) => { const e = { r: true, ...(durOf(r.kind === 'whole' ? 4 : r.q / (r.dot ? 1.5 : 1)) || { d: '4' }) }; if (r.dot) e.dot = 1; e._rest = r; return e; };
    const push = (which, e) => { if (which !== 'L') { U.push(e); tU += evLen(e); } if (which !== 'U') { L.push(e); tL += evLen(e); } };
    for (const s of slots) {
      const gs = s.items.filter(i => !i.rest), rs = s.items.filter(i => i.rest);
      const ups = gs.filter(g => g.dir === 'up'), downs = gs.filter(g => g.dir === 'down'), nones = gs.filter(g => g.dir === 'none');
      if (ups.length && downs.length) {
        const upH = new Set(ups.flatMap(g => g.heads)), dnH = new Set(downs.flatMap(g => g.heads));
        const both = [...upH].filter(h => dnH.has(h)).sort((a, b) => a.y - b.y);
        const onlyU = [...upH].filter(h => !dnH.has(h)), onlyD = [...dnH].filter(h => !upH.has(h));
        let uh = onlyU.slice(), dh = onlyD.slice();
        for (const h of both) {
          if (!onlyU.length && !onlyD.length) {
            // one head with stems both ways is sung by both parts; several heads are split
            if (both.length === 1) { uh.push(h); dh.push(h); }
            else (both.indexOf(h) < Math.ceil(both.length / 2) ? uh : dh).push(h);
          }
          else if (onlyU.length && !onlyD.length) dh.push(h);
          else if (!onlyU.length && onlyD.length) uh.push(h);
          else (Math.min(...onlyU.map(o => Math.abs(o.y - h.y))) < Math.min(...onlyD.map(o => Math.abs(o.y - h.y))) ? uh : dh).push(h);
        }
        for (const g of nones) for (const h of g.heads) (h.y < (Math.min(...uh.map(o => o.y)) + Math.max(...dh.map(o => o.y))) / 2 ? uh : dh).push(h);
        uh.sort((a, b) => a.y - b.y); dh.sort((a, b) => a.y - b.y);
        if (uh.length === 1 && dh.length === 1 && uh[0] === dh[0] && ups[0].q === downs[0].q && ups[0].dot === downs[0].dot && !ups[0].tup === !downs[0].tup) push('both', ev(uh, ups[0]));
        else { push('U', ev(uh, ups[0])); push('L', ev(dh, downs[0])); }
        continue;
      }
      if (gs.length) {
        const hs = [...new Set(gs.flatMap(g => g.heads))].sort((a, b) => a.y - b.y);
        const g = gs.slice().sort((a, b) => (b.dir !== 'none') - (a.dir !== 'none') || b.heads.length - a.heads.length)[0];
        if (hs.length >= 2) { push('U', ev([hs[0]], g)); push('L', ev(hs.slice(1), g)); }
        else if (rs.length) {
          const r = rs[0];
          const noteUp = g.dir === 'up' || (g.dir === 'none' && hs[0].y < r.y);
          push(noteUp ? 'U' : 'L', ev(hs, g));
          push(noteUp ? 'L' : 'U', restEv(r));
        } else if (Math.abs(tU - tL) < EPS) push('both', ev(hs, g));
        else push(tU > tL ? 'L' : 'U', ev(hs, g));
        continue;
      }
      // rests only
      if (rs.length >= 2) {
        const sorted = rs.slice().sort((a, b) => a.y - b.y);
        push('U', restEv(sorted[0])); push('L', restEv(sorted[sorted.length - 1]));
      } else if (Math.abs(tU - tL) < EPS) push('both', restEv(rs[0]));
      else push(tU > tL ? 'L' : 'U', restEv(rs[0]));
    }
    const same = U.length === L.length && U.every((e, i) => e === L[i]);
    return { upper: U, lower: same ? 'same' : L };
  }

  // ---- ties: an arc from a note to the next note of the same part on the same line/space ----
  function arcBetween(h1, xEnd, h2) {
    // after a dotted note the tie starts past the dot
    const xa = R(h1.x1 + (hasDot(h1) ? 0.9 : 0.1) * sp), xb = R(xEnd - 0.1 * sp);
    if (xb - xa < 0.6 * sp) return false;
    // ties start and end a little away from the heads: judge the middle part
    const pad = xb - xa > 3 * sp ? 0.8 * sp : (xb - xa) * 0.2;
    const ca = R(xa + pad), cb = R(xb - pad);
    const other = live.filter(h => h !== h1 && h !== h2 && h.staff === h1.staff && h.x1 > ca - sp && h.x0 < cb + sp);
    const hs = omr.staves[h1.staff];
    for (const side of [-1, 1]) {
      let hit = 0, tot = 0, lastY = null, jumps = 0;
      for (let x = ca; x <= cb; x++) {
        if (nearBar(x, 1)) continue;
        let found = null, skip = false;
        for (let d = R(0.3 * sp); d <= R(1.8 * sp); d++) {
          const y = R(h1.y + side * d);
          if (!inC(x, y)) continue;
          if (other.some(h => x > h.x0 - 0.1 * sp && x < h.x1 + 0.1 * sp && Math.abs(y - h.y) < 0.7 * sp)) { skip = true; break; }
          // thickness of the ink met here, along the column
          let t = 0; while (t < sp * 1.3 && inC(x, y + side * t)) t++;
          if (t >= 1.2 * sp) { skip = true; break; }         // a stem or barline crossing
          if (t <= 0.5 * sp) { found = y; break; }
          break;
        }
        if (skip) continue;
        if (found === null) {
          // an arc lying on a staff line was removed with the line: it shows as a thicker line
          const lo = h1.y + side * 0.3 * sp, hi = h1.y + side * 1.8 * sp;
          for (const ly of hs.lines) {
            if ((ly - lo) * (ly - hi) > 0) continue;
            let a = R(ly), b = R(ly);
            while (inB(x, a - 1) && R(ly) - a < sp) a--;
            while (inB(x, b + 1) && b - R(ly) < sp) b++;
            if (b - a + 1 >= hs.thick + 1 && b - a + 1 <= 0.6 * sp) { found = R(ly); break; }
          }
        }
        tot++;
        if (found !== null) {
          if (lastY !== null && Math.abs(found - lastY) > 0.3 * sp) jumps++;
          lastY = found; hit++;
        }
      }
      if (tot >= 0.4 * sp && hit >= 0.85 * tot && jumps <= 1) return true;
    }
    return false;
  }
  staffIds.forEach((si, k) => {
    for (const which of ['upper', 'lower']) {
      const seq = [];
      measures.forEach((m) => {
        const st = m.staves[k];
        const line = which === 'lower' && st.lower === 'same' ? st.upper : st[which];
        for (const e of line) seq.push(e);
      });
      for (let i = 0; i < seq.length; i++) {
        const e = seq[i];
        if (e.r || e.tie) continue;
        const nx = seq[i + 1];
        let tied = false;
        if (nx && !nx.r) {
          for (const h1 of e._heads) {
            const h2 = nx._heads.find(h => h.step === h1.step);
            if (h2 && arcBetween(h1, h2.x0, h2)) { tied = true; break; }
          }
        } else if (!nx) {
          for (const h1 of e._heads) if (sysX1 - h1.x1 > 1.2 * sp && arcBetween(h1, sysX1 - 0.3 * sp, null)) { tied = true; break; }
        }
        if (tied) e.tie = true;
      }
    }
  });

  // ---- clean output ----
  const used = new Set();
  const clean = (e) => {
    const { _heads, _rest, _cand3, ...o } = e;
    for (const id of o.n || []) used.add(id);
    // kept out of the saved song (not enumerable): only settleTime() reads it
    if (_cand3) Object.defineProperty(o, 'cand3', { value: _cand3, enumerable: false });
    return o;
  };
  const outMeasures = measures.map(m => {
    const o = { staves: m.staves.map(st => ({ upper: st.upper.map(clean), lower: st.lower === 'same' ? 'same' : st.lower.map(clean) })) };
    if (Object.keys(m.bars).length) o.bars = m.bars;
    return o;
  });
  const timeInfo = header[0].time;
  const json = {
    staves: header.map((hd, k) => ({ clef: hd.clef || ctx?.staves?.[k]?.clef || 'G', key: hd.clef || hd.key ? hd.key : (ctx?.staves?.[k]?.key ?? 0) })),
    time: null,
    measures: outMeasures,
  };
  for (const h of heads) if (!used.has(h.id) && !notNotes.includes(h.id) && !stOf.get(h)?.length && h.kind === 'filled') {
    // a filled head with no stem that no part uses is most likely not a note
    notNotes.push(h.id);
  }
  return { json, notNotes, timeInfo, volta: lastVolta, debug: { header, stems, groups, rests, voltas, lines } };
}

// ---------- the whole song ----------
// Reads every system of every page, then settles the time signature from the
// printed one (or from the measures) and fills whole-measure rests.
// Reads every system of a song, one step per system (so a page can show progress).
// pages: [{ omr, ignored }]; masksOf(pi) gives pageMasks() of page pi.
export function* readSongSteps(pages, masksOf, opts = {}) {
  const results = [];
  let ctx = opts.ctx || null;
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    const mk = masksOf(pi);
    const ignored = new Set(page.ignored || []);
    for (let si = 0; si < page.omr.systems.length; si++) {
      const last = pi === pages.length - 1 && si === page.omr.systems.length - 1;
      const r = readSystemLocal(mk, page.omr, si, ctx, { ignored, lastSystem: last });
      unifyKey(r, ctx);
      results.push({ pi, si, r });
      ctx = { staves: r.json.staves, time: null, volta: r.volta };
      yield { pi, si, done: results.length };
    }
  }
  settleTime(results.map(x => x.r), opts.time);
  return results;
}

export function readSongLocal(pages, masksOf, opts = {}) {
  const it = readSongSteps(pages, masksOf, opts);
  for (;;) { const s = it.next(); if (s.done) return s.value; }
}

// Reads one system again, with what the systems before it showed (ctx: { staves, time, volta }).
export function rereadLocal(mk, omr, si, ctx = null, opts = {}) {
  const r = readSystemLocal(mk, omr, si, ctx, opts);
  unifyKey(r, ctx);
  settleTime([r], ctx?.time || null);
  return r;
}

// one key for all staves of a system: a missed sign is likelier than an extra one,
// and a later system showing fewer of the same signs most likely lost some
function unifyKey(r, ctx) {
  const ks = r.json.staves.map(s => s.key).filter(k => k);
  let key = 0;
  if (ks.length) {
    const sign = ks.filter(k => k > 0).length >= ks.filter(k => k < 0).length ? 1 : -1;
    key = sign * Math.max(...ks.filter(k => Math.sign(k) === sign).map(Math.abs));
  }
  const prevKey = ctx?.staves?.[0]?.key;
  if (prevKey && (Math.sign(key) === Math.sign(prevKey) || !key) && Math.abs(key) < Math.abs(prevKey)) key = prevKey;
  r.json.staves.forEach(s => { s.key = key; });
}

// Time signature: the length that most measures add up to (printed digits are only used
// to know where a signature stands); 3 beats count as 6/8 when the rhythm falls in two halves.
// known: a time signature already known from earlier systems.
export function settleTime(rs, known) {
  const lineTotal = (l) => l.reduce((a, e) => a + evLen(e), 0);
  // beamed threes that may be triplets (see readSystemLocal), one id each
  const runsOf = (l) => {
    const ids = [];
    for (let i = 0; i + 2 < l.length; i++) {
      const c = l[i].cand3;
      if (c && l[i + 1].cand3 === c && l[i + 2].cand3 === c && !ids.includes(c)) ids.push(c);
    }
    return ids;
  };
  // a line's length, taking those threes as triplets when that makes it come out whole
  const fitTotal = (l) => {
    const raw = lineTotal(l), n = runsOf(l).length;
    if (Math.abs(raw - Math.round(raw)) < EPS) return raw;
    for (let j = 1; j <= n; j++) { const v = raw - 0.5 * j; if (Math.abs(v - Math.round(v)) < EPS) return v; }
    return raw;
  };
  // each line of each measure votes for its length (most lines are read right even
  // where one part of the measure is not)
  const votes = [];
  let compound = 0, simple = 0;
  rs.forEach((r) => r.json.measures.forEach((m) => {
    if (m.bars?.volta || m.bars?.end || m.bars?.repeatEnd) return;
    const anyRestWhole = m.staves.some(st => [st.upper, st.lower].some(l => Array.isArray(l) && l.some(e => e.r && e.d === '1')));
    if (anyRestWhole) return;
    const lines = m.staves.flatMap(st => st.lower === 'same' ? [st.upper] : [st.upper, st.lower]);
    votes.push(lines.map(l => Math.round(fitTotal(l) * 1e6) / 1e6));
    // in 6/8 the second beat starts half way through; in 3/4 the beats fall on 1 and 2
    // (quarters on beats 2 or 3, halves on beats: 3/4; quarters or dotted quarters half way: 6/8)
    for (const l of lines) {
      if (Math.abs(lineTotal(l) - 3) > EPS) continue;
      let x = 0;
      for (const e of l) {
        const on = Math.round(x * 4), len = evLen(e);
        if (!e.r) {
          if (len === 1 && (on === 4 || on === 8)) simple++;
          if (len === 2 && (on === 0 || on === 4)) simple++;
          if ((len === 1 || len === 1.5) && on === 6) compound++;
        }
        x += len;
      }
    }
  }));
  const printed = rs.find(r => r.timeInfo)?.timeInfo;
  let time = known || null;
  if (!time) {
    const count = {};
    // the first and the last measure are often incomplete: count the others twice
    votes.forEach((ts, i) => { const w = (i === 0 || i === votes.length - 1 ? 1 : 2) / ts.length; for (const t of ts) count[t] = (count[t] || 0) + w; });
    const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
    const q = best ? +best[0] : 4;
    if (Number.isInteger(q) && !(q === 3 && compound > simple)) time = `${q}/4`;
    else time = `${Math.round(q * 2)}/8`;
    if (q > 12 || q <= 0) time = '4/4';
  }
  const len = timeLen(time);
  // make those threes triplets where exactly that fills an overfull measure (not in x/8)
  if (len && !/\/8$/.test(time)) for (const r of rs) for (const m of r.json.measures) for (const st of m.staves) for (const which of ['upper', 'lower']) {
    const l = st[which];
    if (!Array.isArray(l)) continue;
    const ids = runsOf(l);
    if (!ids.length) continue;
    const over = lineTotal(l) - len, k = Math.round(over / 0.5);
    if (k >= 1 && k === ids.length && Math.abs(over - 0.5 * k) < EPS) for (const e of l) if (ids.includes(e.cand3)) e.tup = [3, 2];
  }
  let first = true;
  for (const r of rs) {
    if (r.timeInfo || (first && !known)) r.json.time = time;
    first = false;
    // a whole rest alone in a part fills the measure, whatever the time signature
    for (const m of r.json.measures) for (const st of m.staves) for (const which of ['upper', 'lower']) {
      const l = st[which];
      if (Array.isArray(l) && l.length === 1 && l[0].r && l[0].d === '1' && len && Math.abs(len - 4) > EPS) {
        const d = durOf(len);
        if (d) { delete l[0].dot; Object.assign(l[0], d); }
      }
    }
  }
  return time;
}
