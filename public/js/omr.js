// Geometric reader for printed sheet music.
// It finds staves, noteheads (with their exact line/space position), stems,
// augmentation dots and barlines. Rhythm, voices and repeats are read later
// by localread.js, which refers to the noteheads found here by id.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- image -> grayscale ----------
export function toGray(canvas) {
  const { width: W, height: H } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const g = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    const a = d[j + 3] / 255;   // transparent pixels count as white paper
    g[i] = Math.round((0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) * a + 255 * (1 - a));
  }
  return { g, W, H };
}

function otsu(g) {
  const hist = new Float64Array(256);
  for (const v of g) hist[v]++;
  const N = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = N - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  return t;
}

// ink mask: global Otsu combined with a local mean, so photos with uneven light still work
export function binarize({ g, W, H }) {
  const t = otsu(g);
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += g[y * W + x];
      I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.min(W, H) / 60));
  const B = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      const s = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
      const mean = s / ((y1 - y0) * (x1 - x0));
      const v = g[y * W + x];
      B[y * W + x] = (v < Math.min(t * 1.1, mean - 12)) || v < t * 0.55 ? 1 : 0;
    }
  }
  return { B, W, H, t };
}

// ---------- deskew: pick the small rotation that makes staff lines sharpest ----------
export function skewAngle({ B, W, H }) {
  const step = Math.max(1, Math.round(W / 600));
  const pts = [];
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += step) if (B[y * W + x]) pts.push(x, y);
  let best = 0, bestScore = -1;
  const score = (deg) => {
    const a = Math.tan(deg * Math.PI / 180);
    const rows = new Float64Array(H + 2 * W);
    for (let i = 0; i < pts.length; i += 2) {
      const yy = Math.round(pts[i + 1] - pts[i] * a) + W;
      if (yy >= 0 && yy < rows.length) rows[yy]++;
    }
    let s = 0;
    for (const v of rows) s += v * v;
    return s;
  };
  for (let deg = -4; deg <= 4.001; deg += 0.25) {
    const s = score(deg);
    if (s > bestScore) { bestScore = s; best = deg; }
  }
  for (let deg = best - 0.2; deg <= best + 0.2001; deg += 0.05) {
    const s = score(deg);
    if (s > bestScore) { bestScore = s; best = deg; }
  }
  return Math.round(best * 100) / 100;
}

export function rotateCanvas(src, deg) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.translate(c.width / 2, c.height / 2);
  x.rotate(-deg * Math.PI / 180);
  x.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

// ---------- staves ----------
function findStaves({ B, W, H }) {
  const rows = new Int32Array(H);
  for (let y = 0; y < H; y++) { let c = 0; for (let x = 0; x < W; x++) c += B[y * W + x]; rows[y] = c; }
  // a staff line row has a long horizontal run; use the longest run per row
  const longest = new Int32Array(H);
  for (let y = 0; y < H; y++) {
    let run = 0, best = 0;
    for (let x = 0; x < W; x++) { if (B[y * W + x]) { run++; if (run > best) best = run; } else run = 0; }
    longest[y] = best;
  }
  const maxRun = Math.max(...longest);
  const cand = [];
  // the last system of a page is often shorter than the others
  for (let y = 0; y < H; y++) if (longest[y] > 0.12 * maxRun && longest[y] > W * 0.1) cand.push(y);
  const groups = [];
  for (const y of cand) {
    const gq = groups[groups.length - 1];
    if (gq && y - gq[gq.length - 1] <= 2) gq.push(y); else groups.push([y]);
  }
  const lines = groups.map(gq => ({ y: gq.reduce((a, b) => a + b, 0) / gq.length, t: gq.length }));
  const staves = [];
  let i = 0;
  while (i + 4 < lines.length) {
    const ys = lines.slice(i, i + 5).map(l => l.y);
    const d = ys.slice(1).map((v, k) => v - ys[k]);
    const mn = Math.min(...d), mx = Math.max(...d);
    if (mn > 5 && mx - mn <= Math.max(2.5, mn * 0.15)) {
      staves.push({ lines: ys, thick: Math.max(...lines.slice(i, i + 5).map(l => l.t)) });
      i += 5;
    } else i++;
  }
  for (const s of staves) {
    // horizontal extent: longest run where most of the five lines have ink (bridging tiny gaps;
    // one line alone can break up next to a heavy glyph)
    const ys = s.lines.map(Math.round);
    const lineInk = (x) => { let n = 0; for (const y of ys) if (B[y * W + x] || B[(y - 1) * W + x] || B[(y + 1) * W + x]) n++; return n >= 3; };
    let bestA = 0, bestB = 0, a = -1, gap = 0;
    for (let x = 0; x <= W; x++) {
      const on = x < W && lineInk(x);
      if (on) { if (a < 0) a = x; gap = 0; }
      else if (a >= 0) {
        gap++;
        if (gap > 3 || x === W) { const b = x - gap; if (b - a > bestB - bestA) { bestA = a; bestB = b; } a = -1; gap = 0; }
      }
    }
    s.x0 = bestA; s.x1 = bestB;
    s.top = s.lines[0]; s.bottom = s.lines[4];
  }
  return staves;
}

// ---------- morphology helpers ----------
export function removeStaffLines(B, W, H, staves) {
  const C = B.slice();
  for (const s of staves) {
    const t = s.thick;
    for (const ly of s.lines) {
      const y0 = Math.round(ly - t / 2 - 0.5), y1 = Math.round(ly + t / 2 + 0.5);
      const ya = clamp(y0 - 1, 0, H - 1), yb = clamp(y1 + 1, 0, H - 1);
      for (let x = Math.max(0, s.x0 - 2); x < Math.min(W, s.x1 + 3); x++) {
        const keep = B[ya * W + x] || B[yb * W + x];
        if (!keep) for (let y = clamp(y0, 0, H - 1); y <= clamp(y1, 0, H - 1); y++) C[y * W + x] = 0;
      }
    }
  }
  return C;
}

// opening of mask M with an axis-aligned ellipse (rx, ry)
function openEllipse(M, W, H, rx, ry) {
  const L = new Int32Array(W * H), R = new Int32Array(W * H);
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x < W; x++) { const i = y * W + x; run = M[i] ? run + 1 : 0; L[i] = run; }
    run = 0;
    for (let x = W - 1; x >= 0; x--) { const i = y * W + x; run = M[i] ? run + 1 : 0; R[i] = run; }
  }
  const iry = Math.floor(ry);
  const hw = [];
  for (let dy = -iry; dy <= iry; dy++) hw.push(Math.floor(rx * Math.sqrt(Math.max(0, 1 - (dy / ry) ** 2))));
  const E = new Uint8Array(W * H);
  const cores = [];
  for (let y = iry; y < H - iry; y++) {
    for (let x = 0; x < W; x++) {
      if (!M[y * W + x]) continue;
      let ok = true;
      for (let k = 0; k < hw.length && ok; k++) {
        const i = (y + k - iry) * W + x;
        if (L[i] <= hw[k] || R[i] <= hw[k]) ok = false;
      }
      if (ok) { E[y * W + x] = 1; cores.push(x, y); }
    }
  }
  const O = new Uint8Array(W * H);
  for (let c = 0; c < cores.length; c += 2) {
    const x = cores[c], y = cores[c + 1];
    for (let k = 0; k < hw.length; k++) {
      const yy = y + k - iry, w = hw[k];
      for (let xx = Math.max(0, x - w); xx <= Math.min(W - 1, x + w); xx++) O[yy * W + xx] = 1;
    }
  }
  return O;
}

// 4-connected component labelling; returns per-component pixel lists and bboxes
function components(M, W, H, keepPixels = false) {
  const lab = new Int32Array(W * H);
  const comps = [];
  const stack = [];
  for (let i = 0; i < W * H; i++) {
    if (!M[i] || lab[i]) continue;
    const id = comps.length + 1;
    const c = { x0: 1e9, y0: 1e9, x1: -1, y1: -1, n: 0, px: keepPixels ? [] : null };
    lab[i] = id; stack.push(i);
    while (stack.length) {
      const p = stack.pop();
      const x = p % W, y = (p - x) / W;
      c.n++;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      if (keepPixels) c.px.push(x, y);
      if (x > 0 && M[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack.push(p - 1); }
      if (x < W - 1 && M[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && M[p - W] && !lab[p - W]) { lab[p - W] = id; stack.push(p - W); }
      if (y < H - 1 && M[p + W] && !lab[p + W]) { lab[p + W] = id; stack.push(p + W); }
    }
    comps.push(c);
  }
  return { lab, comps };
}

// white regions not reachable from the border (4-connected background)
function holesOf(M, W, H) {
  const seen = new Uint8Array(W * H);
  const stack = [];
  const push = (i) => { if (!M[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const p = stack.pop();
    const x = p % W, y = (p - x) / W;
    if (x > 0) push(p - 1); if (x < W - 1) push(p + 1);
    if (y > 0) push(p - W); if (y < H - 1) push(p + W);
  }
  const Hh = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) Hh[i] = !M[i] && !seen[i] ? 1 : 0;
  return Hh;
}

// ---------- main ----------
export function analyze(canvas) {
  const gray = toGray(canvas);
  const { B, W, H } = binarize(gray);
  const staves = findStaves({ B, W, H });
  if (staves.length === 0) return { W, H, staves, systems: [], heads: [], barlines: [], sp: 0 };
  const diffs = staves.map(s => (s.lines[4] - s.lines[0]) / 4).sort((a, b) => a - b);
  const sp = diffs[Math.floor(diffs.length / 2)];
  const C = removeStaffLines(B, W, H, staves);

  const staffOf = (yc, margin) => {
    let best = -1, bd = 1e9;
    staves.forEach((s, i) => {
      if (yc >= s.top - margin * sp && yc <= s.bottom + margin * sp) {
        const d = Math.abs(yc - (s.top + s.bottom) / 2);
        if (d < bd) { bd = d; best = i; }
      }
    });
    return best;
  };
  const clefZone = (si, xc) => xc < staves[si].x0 + 3.2 * sp;

  const heads = [];
  // filled heads
  const O = openEllipse(C, W, H, sp * 0.36, sp * 0.26);
  const { lab: olab, comps: ocomps } = components(O, W, H);
  const addFilled = (x0, x1, y0, y1) => {
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < 0.85 * sp || w > 2.0 * sp || h < 0.75 * sp || h > 4.6 * sp) return;
    const xc = (x0 + x1 + 1) / 2;
    const nh = Math.max(1, Math.round(h / (0.95 * sp)));
    for (let j = 0; j < nh; j++) {
      const hy = y0 + (j + 0.5) * h / nh;
      const si = staffOf(hy, 2.8);
      if (si < 0 || clefZone(si, xc)) continue;
      heads.push({ kind: 'filled', x: xc, y: hy, x0, x1: x1 + 1, staff: si });
    }
  };
  ocomps.forEach((c, k) => {
    const w = c.x1 - c.x0 + 1, h = c.y1 - c.y0 + 1;
    if (w > 2.0 * sp && w <= 3.3 * sp && h >= 0.75 * sp && h <= 4.6 * sp) {
      // a second (two heads side by side on one stem): split where the shape is thinnest
      const id = k + 1, cols = [];
      for (let x = c.x0; x <= c.x1; x++) { let n = 0; for (let y = c.y0; y <= c.y1; y++) if (olab[y * W + x] === id) n++; cols.push(n); }
      let cut = -1, best = Infinity;
      for (let i = Math.round(0.35 * w); i <= Math.round(0.65 * w); i++) if (cols[i] < best) { best = cols[i]; cut = i; }
      const part = (a, b) => {
        let y0 = Infinity, y1 = -1;
        for (let x = a; x <= b; x++) for (let y = c.y0; y <= c.y1; y++) if (olab[y * W + x] === id) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (y1 >= 0) addFilled(a, b, y0, y1);
      };
      part(c.x0, c.x0 + cut); part(c.x0 + cut + 1, c.x1);
      return;
    }
    addFilled(c.x0, c.x1, c.y0, c.y1);
  });

  // hollow heads: interiors are small, elongated slits tilted up to the right
  const hollow = [];
  for (const M of [B, C]) {
    const Hm = holesOf(M, W, H);
    const { comps } = components(Hm, W, H, true);
    const frags = comps.filter(c => (c.x1 - c.x0 + 1) <= 1.3 * sp && (c.y1 - c.y0 + 1) <= 1.0 * sp);
    frags.forEach(f => { let sx = 0, sy = 0; for (let i = 0; i < f.px.length; i += 2) { sx += f.px[i]; sy += f.px[i + 1]; } f.cx = sx / f.n; f.cy = sy / f.n; });
    frags.sort((a, b) => a.cx - b.cx || a.cy - b.cy);
    const groups = [];
    for (const f of frags) {
      const gq = groups.find(q => Math.abs(q.cx - f.cx) < 0.5 * sp && Math.abs(q.cy - f.cy) < 0.6 * sp);
      if (gq) {
        gq.px = gq.px.concat(f.px);
        let sx = 0, sy = 0; for (let i = 0; i < gq.px.length; i += 2) { sx += gq.px[i]; sy += gq.px[i + 1]; }
        gq.cx = sx / (gq.px.length / 2); gq.cy = sy / (gq.px.length / 2);
      } else groups.push({ px: f.px.slice(), cx: f.cx, cy: f.cy });
    }
    for (const gq of groups) {
      const n = gq.px.length / 2;
      if (n < 0.08 * sp * sp || n > 0.75 * sp * sp) continue;
      let xmin = 1e9, xmax = -1, ymin = 1e9, ymax = -1, sxx = 0, syy = 0, sxy = 0;
      for (let i = 0; i < gq.px.length; i += 2) {
        const x = gq.px[i], y = gq.px[i + 1];
        xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
        const dx = x - gq.cx, dy = y - gq.cy;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      const w = xmax - xmin + 1, h = ymax - ymin + 1;
      if (w < 0.5 * sp || h < 0.25 * sp) continue;
      sxx /= n; syy /= n; sxy /= n;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy;
      const l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det));
      if (l2 <= 0) continue;
      const ratio = l1 / l2;
      // major axis direction
      let vx = sxy, vy = l1 - sxx;
      if (Math.abs(vx) + Math.abs(vy) < 1e-9) { vx = 1; vy = 0; }
      const ang = ((Math.atan2(-vy, vx) * 180 / Math.PI) % 180 + 180) % 180;
      const si = staffOf(gq.cy, 2.8);
      if (si < 0 || clefZone(si, gq.cx)) continue;
      const pos = (staves[si].bottom - gq.cy) / (sp / 2);
      const off = Math.abs(pos - Math.round(pos));
      // a bold head's slit sits a little off its centre: a very thin slit may be further off
      let ok = ang >= 8 && ang <= 48 && (off <= 0.15 && (ratio >= 5 || (ratio >= 2.8 && off <= 0.08)) || off <= 0.25 && ratio >= 7);
      // whole notes of some fonts: a wider hole leaning back, inside thick walls
      if (!ok && ang >= 95 && ang <= 140 && ratio >= 1.6 && ratio <= 4 && off <= 0.15 && w >= 0.5 * sp && h >= 0.6 * sp) {
        const y = Math.round(gq.cy + (staves[si].lines.some(ly => Math.abs(ly - gq.cy) < 2) ? 0.25 * sp : 0));
        let a = xmin - 1, b = xmax + 1;
        while (a > 0 && C[y * W + a] && xmin - a < sp) a--;
        while (b < W - 1 && C[y * W + b] && b - xmax < sp) b++;
        const left = xmin - 1 - a, right = b - xmax - 1, outer = b - a - 1;
        ok = left >= 0.15 * sp && right >= 0.15 * sp && outer >= 1.3 * sp && outer <= 2.4 * sp;
      }
      if (!ok) continue;
      if (hollow.some(o => Math.abs(o.x - gq.cx) < 0.4 * sp && Math.abs(o.y - gq.cy) < 0.4 * sp)) continue;
      hollow.push({ kind: 'hollow', x: gq.cx, y: gq.cy, x0: Math.round(gq.cx - 0.6 * sp), x1: Math.round(gq.cx + 0.6 * sp), staff: si });
    }
  }
  // the white gap between two filled heads a third apart (closed by their stem) is not a head
  const filledHeads = heads.slice();
  const squeezed = (o) => [-1, 1].every(side => filledHeads.some(f => f.staff === o.staff && side * (f.y - o.y) >= 0.25 * sp && side * (f.y - o.y) < 0.7 * sp &&
    Math.min(f.x1, o.x1) - Math.max(f.x0, o.x0) > 0.5 * sp));
  heads.push(...hollow.filter(o => !squeezed(o)));

  // attributes: pitch step, stem direction, augmentation dot
  const ink = (x, y) => x >= 0 && y >= 0 && x < W && y < H && B[y * W + x];
  const runV = (x, y, dy) => {
    let L = 0, yy = Math.round(y);
    while (yy >= 0 && yy < H && (ink(x, yy) || ink(x + 1, yy) || ink(x + 2, yy))) { yy += dy; L++; }
    return L;
  };
  for (const hd of heads) {
    const s = staves[hd.staff];
    hd.step = Math.round((s.bottom - hd.y) / (sp / 2));
    const up = Math.max(runV(hd.x1 - 3, hd.y, -1), runV(hd.x1 - 4, hd.y, -1));
    const dn = Math.max(runV(hd.x0, hd.y, 1), runV(hd.x0 - 1, hd.y, 1));
    hd.stem = ((up > 2.2 * sp ? 'up' : '') + (dn > 2.2 * sp ? 'down' : '')) || 'none';
    hd.dot = false;
    const yy0 = Math.max(0, Math.round(hd.y - 0.75 * sp)), yy1 = Math.min(H, Math.round(hd.y + 0.75 * sp));
    const xx0 = Math.round(hd.x1 + 0.15 * sp), xx1 = Math.min(W, Math.round(hd.x1 + 1.4 * sp));
    if (xx1 > xx0 && yy1 > yy0) {
      const ww = xx1 - xx0, hh = yy1 - yy0;
      const win = new Uint8Array(ww * hh);
      for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) win[y * ww + x] = C[(y + yy0) * W + x + xx0];
      const { comps } = components(win, ww, hh);
      for (const c of comps) {
        const cw = c.x1 - c.x0 + 1, ch = c.y1 - c.y0 + 1;
        if (ch >= 0.2 * sp && ch <= 0.5 * sp && cw >= 0.2 * sp && cw <= 0.5 * sp && c.n > 0.5 * cw * ch) hd.dot = true;
      }
    }
  }
  // de-duplicate
  heads.sort((a, b) => a.staff - b.staff || a.x - b.x || b.y - a.y);
  const uniq = [];
  for (const h of heads) {
    if (uniq.some(u => u.staff === h.staff && Math.abs(u.x - h.x) < 0.5 * sp && u.step === h.step)) continue;
    uniq.push(h);
  }

  // systems: consecutive staves joined by a vertical line at their left edge
  const systems = [];
  staves.forEach((s, i) => {
    const last = systems[systems.length - 1];
    if (last) {
      const prev = staves[last[last.length - 1]];
      if (Math.abs(prev.x0 - s.x0) < 8 && s.top - prev.bottom < 15 * sp) {
        let hit = 0, tot = 0;
        for (let y = Math.round(prev.bottom); y < Math.round(s.top); y++) {
          tot++;
          if (ink(s.x0, y) || ink(s.x0 + 1, y) || ink(s.x0 + 2, y) || ink(s.x0 - 1, y)) hit++;
        }
        if (tot && hit / tot > 0.95) { last.push(i); return; }
      }
    }
    systems.push([i]);
  });

  // barlines: thin columns covering every staff of the system from top to bottom line
  const barlines = [];
  systems.forEach((sys, sysIdx) => {
    const x0 = Math.min(...sys.map(i => staves[i].x0)), x1 = Math.max(...sys.map(i => staves[i].x1));
    const full = new Uint8Array(W);
    for (let x = x0; x <= x1; x++) {
      let ok = true;
      for (const si of sys) {
        const s = staves[si];
        let miss = 0;
        for (let y = Math.round(s.top); y <= Math.round(s.bottom); y++) if (!B[y * W + x]) miss++;
        if (miss > 1) { ok = false; break; }
      }
      full[x] = ok ? 1 : 0;
    }
    const runs = [];
    for (let x = x0; x <= x1 + 1; x++) {
      if (x <= x1 && full[x]) { if (!runs.length || runs[runs.length - 1].b !== x - 1) runs.push({ a: x, b: x }); else runs[runs.length - 1].b = x; }
    }
    const sysHeads = uniq.filter(h => sys.includes(h.staff));
    const good = runs.filter(r => (r.b - r.a + 1) <= 0.75 * sp &&
      !sysHeads.some(h => Math.abs(h.x - (r.a + r.b) / 2) < 0.9 * sp));
    // merge runs closer than 1 staff space (double / repeat barlines)
    const merged = [];
    for (const r of good) {
      const m = merged[merged.length - 1];
      if (m && r.a - m.b < 1.0 * sp) { m.b = r.b; m.parts.push(r); } else merged.push({ a: r.a, b: r.b, parts: [r] });
    }
    const s0 = staves[sys[0]];
    const dotAt = (x, si) => {
      // repeat dots sit in the 2nd and 3rd spaces
      const s = staves[si];
      let found = 0;
      for (const k of [1, 2]) {
        const yc = (s.lines[k] + s.lines[k + 1]) / 2;
        let c = 0, n = 0;
        let hit = false;
        for (let dy = -0.15; dy <= 0.151 && !hit; dy += 0.075) {
          c = 0; n = 0;
          for (let y = Math.round(yc + dy * sp - 0.12 * sp); y <= Math.round(yc + dy * sp + 0.12 * sp); y++)
            for (let xx = Math.round(x - 0.12 * sp); xx <= Math.round(x + 0.12 * sp); xx++) { n++; c += ink(xx, y) ? 1 : 0; }
          if (c / n > 0.75) hit = true;
        }
        if (hit) found++;
      }
      return found === 2;
    };
    for (const m of merged) {
      const thick = Math.max(...m.parts.map(p => p.b - p.a + 1));
      const kind = m.parts.length >= 2 ? (thick > 0.3 * sp ? 'heavy-double' : 'double') : (thick > 0.3 * sp ? 'heavy' : 'single');
      let left = false, right = false;
      for (let dx = 0.3; dx <= 1.1; dx += 0.05) {
        if (dotAt(m.a - dx * sp, sys[0])) left = true;
        if (dotAt(m.b + dx * sp, sys[0])) right = true;
      }
      const atStart = m.a - x0 < 0.6 * sp;
      if (atStart) { left = false; right = false; }
      barlines.push({ system: sysIdx, x: Math.round((m.a + m.b) / 2), a: m.a, b: m.b, kind, repeatEnd: left, repeatStart: right, systemStart: atStart });
    }
  });

  const names = 'C D E F G A B'.split(' ');
  uniq.forEach((h, i) => {
    h.id = i + 1;
    h.system = systems.findIndex(sys => sys.includes(h.staff));
    const dia = 30 + h.step;                       // treble: bottom line is E4
    h.treble = names[((dia % 7) + 7) % 7] + Math.floor(dia / 7);
    h.x = Math.round(h.x * 10) / 10; h.y = Math.round(h.y * 10) / 10;
  });
  // the masks stay with this result only (not saved); localread.js reuses them
  return { W, H, sp, staves, systems, heads: uniq, barlines, threshold: 0, masks: { B, C } };
}

// rough check that a page looks like clean printed music we can read geometrically
export function quality(res) {
  if (!res.staves.length) return { ok: false, reason: 'Không tìm thấy khuông nhạc nào. Ảnh có bị nghiêng mạnh, mờ hoặc quá nhỏ không?' };
  if (res.sp < 9) return { ok: false, reason: 'Ảnh quá nhỏ: khoảng cách giữa các dòng kẻ chỉ ' + res.sp.toFixed(1) + ' điểm ảnh. Hãy dùng ảnh rõ hơn.' };
  if (!res.heads.length) return { ok: false, reason: 'Không tìm thấy đầu nốt nào.' };
  return { ok: true };
}

// Full pipeline for one page: optional rescale and deskew, then analyse.
export function readPage(srcCanvas) {
  let canvas = srcCanvas;
  // keep the page at a size where staff spaces are ~14-22 px
  let res = analyze(canvas);
  if (res.staves.length === 0 || res.staves.length < 2 && res.heads.length < 4) {
    const ang = skewAngle(binarize(toGray(canvas)));
    if (Math.abs(ang) >= 0.1) { canvas = rotateCanvas(canvas, ang); res = analyze(canvas); res.rotated = ang; }
  } else {
    // even with staves found, a tilt above 0.3° shifts heads by a step at the far end
    const ang = skewAngle(binarize(toGray(canvas)));
    if (Math.abs(ang) >= 0.3) { canvas = rotateCanvas(canvas, ang); res = analyze(canvas); res.rotated = ang; }
  }
  // the detector is tuned for staff spaces of ~16 px: normalise the page size
  if (res.sp && (res.sp < 14.5 || res.sp > 19)) {
    const f = 16.5 / res.sp;
    const c = document.createElement('canvas');
    c.width = Math.round(canvas.width * f); c.height = Math.round(canvas.height * f);
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(canvas, 0, 0, c.width, c.height);
    canvas = c;
    const rot = res.rotated;
    res = analyze(canvas);
    res.rotated = rot; res.scaled = f;
  }
  res.canvas = canvas;
  return res;
}
