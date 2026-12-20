// Turns the reading of each system (Claude's JSON + the geometric noteheads)
// into a playable score: real pitches, measure timing, repeats and parts.

export const DUR = { '1': 4, '2': 2, '4': 1, '8': 0.5, '16': 0.25, '32': 0.125, '64': 0.0625 };
const LETTERS = 'CDEFGAB';
const SEMI = [0, 2, 4, 5, 7, 9, 11];
// diatonic number (octave*7 + letter) of the bottom staff line for each clef
const CLEF_BOTTOM = { G: 4 * 7 + 2, G8: 3 * 7 + 2, G8va: 5 * 7 + 2, F: 2 * 7 + 4, F8: 1 * 7 + 4, C1: 4 * 7 + 0 - 0, C3: 3 * 7 + 3, C4: 3 * 7 + 1 };
const SHARPS = 'FCGDAEB', FLATS = 'BEADGCF';
const ACC = { '#': 1, 'b': -1, 'n': 0, 'x': 2, 'bb': -2 };

export function evLen(e) {
  let q = DUR[String(e.d)] ?? 1;
  if (e.dot === 1) q *= 1.5; else if (e.dot === 2) q *= 1.75;
  if (Array.isArray(e.tup) && e.tup[0] > 0) q *= e.tup[1] / e.tup[0];
  return q;
}

// Every measure length a time signature allows, in quarter notes: '3/4' -> [3]; the
// hymnals' mixed meter ("23" over "4", 2/4 and 3/4 by turns) is written '2/4+3/4' -> [2, 3].
export function timeLens(time) {
  return String(time || '').split('+').map(p => /^(\d+)\s*\/\s*(\d+)$/.exec(p.trim())).filter(Boolean).map(m => +m[1] * 4 / +m[2]);
}
export function timeLen(time) {
  const ls = timeLens(time);
  return ls.length ? ls[0] : null;
}

export function pitchName(midi) {
  const names = ['Đô', 'Đô#', 'Rê', 'Mi♭', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'Si♭', 'Si'];
  return names[midi % 12] + (Math.floor(midi / 12) - 1);
}
export function letterName(midi) {
  const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
  return names[midi % 12] + (Math.floor(midi / 12) - 1);
}

// The written name of a note (letter + sharps/flats), kept when the song is
// transposed: the new key is the one with fewer accidentals, and every note is
// spelled in it the way the original was spelled in the original key.
const VI = ['Đô', 'Rê', 'Mi', 'Fa', 'Sol', 'La', 'Si'];
const FIFTHS = [0, 2, 4, -1, 1, 3, 5]; // C D E F G A B on the circle of fifths
export function spellNote(dia, alter, key = 0, tr = 0) {
  const li = ((dia % 7) + 7) % 7;
  let f = FIFTHS[li] + 7 * (alter || 0);
  let oct = Math.floor(dia / 7);
  const midi = 12 * (oct + 1) + SEMI[li] + (alter || 0) + tr;
  if (tr) {
    let k2 = (((key || 0) + 7 * tr) % 12 + 12) % 12;
    if (k2 > 6) k2 -= 12;
    f += k2 - (key || 0);
  }
  const L = 'FCGDAEB'[((f + 1) % 7 + 7) % 7], a = Math.floor((f + 1) / 7);
  const l2 = LETTERS.indexOf(L);
  oct = Math.round((midi - SEMI[l2] - a) / 12) - 1;
  const sign = a > 0 ? '♯'.repeat(a) : a < 0 ? '♭'.repeat(-a) : '';
  return { name: VI[l2] + sign, oct };
}

function keyAlter(key, letter) {
  if (key > 0 && SHARPS.slice(0, key).includes(letter)) return 1;
  if (key < 0 && FLATS.slice(0, -key).includes(letter)) return -1;
  return 0;
}

// A head may be shared by both parts. Its pitch is computed once per staff.
function headMap(page) {
  const m = new Map();
  for (const h of page.omr.heads) m.set(h.id, h);
  return m;
}

// Flatten pages -> systems -> measures, resolving clef/key/time carried from earlier systems.
export function flatten(song) {
  const out = [];
  let lastStaves = null, lastTime = null;
  song.pages.forEach((page, pi) => {
    const heads = headMap(page);
    (page.read || []).forEach((sys, si) => {
      if (!sys) return;
      const staffIdx = page.omr.systems[si] || [];
      const staves = staffIdx.map((_, k) => {
        const own = sys.staves?.[k] || {};
        const prev = lastStaves?.[Math.min(k, (lastStaves?.length || 1) - 1)] || {};
        return { clef: own.clef || prev.clef || 'G', key: Number.isFinite(own.key) ? own.key : (prev.key ?? 0) };
      });
      let time = sys.time || lastTime, cur = staves;
      (sys.measures || []).forEach((m, mi) => {
        if (m.time) time = m.time; // a time change inside the system
        // a key change inside the system: from this measure on
        if (Array.isArray(m.keys)) cur = cur.map((sv, k) => (Number.isFinite(m.keys[k]) ? { ...sv, key: m.keys[k] } : sv));
        out.push({ page: pi, system: si, mIndex: mi, staffIdx, staves: cur, time, bars: m.bars || {}, text: m.text || '', raw: m, heads });
      });
      lastStaves = cur; lastTime = time;
    });
  });
  // guess the time signature if never printed: most common measure length
  if (!out.some(m => m.time)) {
    const counts = {};
    for (const m of out) {
      const l = Math.max(0, ...(m.raw.staves || []).map(s => (s.upper || []).reduce((a, e) => a + evLen(e), 0)));
      counts[l] = (counts[l] || 0) + 1;
    }
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] < 0.5 * out.length) {
      // no length most measures share: unmeasured chant, its barlines only end the lines
      out.forEach(m => { m.timeFree = true; });
    } else {
      const q = best ? +best[0] : 4;
      const t = Number.isInteger(q) ? `${q}/4` : `${Math.round(q * 2)}/8`;
      out.forEach(m => { m.time = t; m.timeGuessed = true; });
    }
  }
  return out;
}

// Pitches for one measure: applies clef, key signature, printed accidentals (which
// last until the barline) and ties carried from the previous measure.
function measurePitches(m, carry) {
  const res = []; // per staff: { upper: [notes], lower: [notes] }
  (m.raw.staves || []).forEach((st, k) => {
    const sv = m.staves[Math.min(k, m.staves.length - 1)] || { clef: 'G', key: 0 };
    const bottom = CLEF_BOTTOM[sv.clef] ?? CLEF_BOTTOM.G;
    const lines = { upper: st.upper || [], lower: st.lower === 'same' || !st.lower ? (st.upper || []) : st.lower };
    // collect events with onsets to apply accidentals in time order
    const items = [];
    for (const which of ['upper', 'lower']) {
      let t = 0;
      lines[which].forEach((e, i) => { items.push({ which, i, t, e }); t += evLen(e); });
    }
    items.sort((a, b) => a.t - b.t);
    const local = new Map(); // diatonic -> alter, for this staff in this measure
    const pitchOf = new Map(); // key `${which}:${i}:${id}` -> midi
    for (const it of items) {
      const e = it.e;
      if (e.r || !e.n) continue;
      for (const id of e.n) {
        const h = m.heads.get(id);
        if (!h) continue;
        const dia = bottom + h.step;
        const letter = LETTERS[((dia % 7) + 7) % 7];
        const octave = Math.floor(dia / 7);
        const printed = e.acc && (e.acc[id] ?? e.acc[String(id)]);
        let alter;
        if (printed !== undefined && printed in ACC) { alter = ACC[printed]; local.set(dia, alter); }
        else if (local.has(dia)) alter = local.get(dia);
        else if (it.t === 0 && carry.has(`${k}:${it.which}:${dia}`)) alter = carry.get(`${k}:${it.which}:${dia}`);
        else alter = keyAlter(sv.key, letter);
        const midi = 12 * (octave + 1) + SEMI[LETTERS.indexOf(letter)] + alter;
        pitchOf.set(`${it.which}:${it.i}:${id}`, { midi, dia, alter });
      }
    }
    const staffRes = {};
    for (const which of ['upper', 'lower']) {
      let t = 0;
      staffRes[which] = lines[which].map((e, i) => {
        const len = evLen(e);
        const notes = e.r || !e.n ? [] : e.n.map(id => ({ id, ...(pitchOf.get(`${which}:${i}:${id}`) || {}) })).filter(n => n.midi !== undefined);
        const ev = { t, len, rest: !!e.r || !notes.length, notes, tie: !!e.tie, src: e };
        t += len;
        return ev;
      });
      staffRes[which].total = t;
    }
    res.push(staffRes);
  });
  return res;
}

// Unmeasured singing (psalm verses, the masses' chant): barlines only end its phrases, so a
// "measure" there holds a whole line. Such a measure has every voice of one length, longer than
// the time signature allows, and is either at least twice that long, or one of many like it:
// most of its section (to a double bar or a change of time) or two more within three measures.
// It is marked m.free and not held to the time signature.
function markFreeMeter(measures) {
  const over = measures.map(m => {
    const lens = timeLens(m.time);
    const tots = m.info.flatMap(st => ['upper', 'lower'].filter(w => st[w].length).map(w => st[w].total));
    if (!lens.length || !tots.length) return 0;
    const max = Math.max(...tots);
    if (tots.some(t => Math.abs(t - max) > 1e-6)) return 0;
    const r = max / Math.max(...lens);
    return r > 1 + 1e-6 ? r : 0;
  });
  const sections = [];
  let cur = [];
  measures.forEach((m, i) => {
    if (cur.length && (m.raw.time || m.time !== measures[i - 1].time)) { sections.push(cur); cur = []; }
    cur.push(i);
    if (m.bars.end) { sections.push(cur); cur = []; }
  });
  if (cur.length) sections.push(cur);
  for (const sec of sections) {
    const n = sec.filter(i => over[i]).length;
    const most = n >= 3 && n >= 0.4 * sec.length;
    for (const i of sec) {
      if (!over[i]) continue;
      const near = over.slice(Math.max(0, i - 3), i + 4).filter(Boolean).length - 1;
      if (most || over[i] >= 2 - 1e-6 || near >= 2) measures[i].free = true;
    }
  }
}

// Checks one measure. Returns human-readable problems (Vietnamese).
function checkMeasure(m, info, idx, all) {
  const problems = [];
  const totals = [];
  info.forEach((st, k) => {
    for (const which of ['upper', 'lower']) {
      if (!st[which].length) continue;
      totals.push({ k, which, total: st[which].total });
    }
  });
  if (!totals.length) { problems.push('Ô nhịp trống'); return problems; }
  const max = Math.max(...totals.map(t => t.total));
  // the length to hold the measure to: the one it has if the time signature allows it, else the
  // longest allowed when it is over, else the nearest allowed above it
  const lens = timeLens(m.time);
  const expected = !lens.length ? null : lens.find(l => Math.abs(l - max) < 1e-6) ??
    (max > Math.max(...lens) ? Math.max(...lens) : Math.min(...lens.filter(l => l > max)));
  const lbl = (t) => `khuông ${t.k + 1} ${t.which === 'upper' ? 'bè trên' : 'bè dưới'}`;
  for (const t of totals) {
    if (Math.abs(t.total - max) > 1e-6) problems.push(`${lbl(t)} dài ${fmtBeats(t.total)}, các bè khác ${fmtBeats(max)}`);
  }
  if (expected && !m.free) {
    if (max > expected + 1e-6) problems.push(`Dư nhịp: ${fmtBeats(max)} trong khi nhịp ${m.time} là ${fmtBeats(expected)}`);
    else if (max < expected - 1e-6) {
      const first = idx === 0, last = idx === all.length - 1;
      const prev = all[idx - 1], next = all[idx + 1];
      const boundary = first || last || m.bars.end || m.bars.repeatEnd || m.bars.repeatStart || m.text ||
        // the refrain ("ĐK:") starting with a pickup, or the verse before it ending on part of a measure
        m.raw.refrain || (next && next.raw.refrain) ||
        (prev && (prev.bars.end || prev.bars.repeatEnd)) || (next && (next.bars.repeatStart || next.bars.volta !== m.bars.volta)) ||
        // a section ending on part of a measure, with the next one starting on the rest of it
        [prev, next].some(o => o && o.len < expected - 1e-6 && Math.abs(o.len + max - expected) < 1e-6);
      if (!boundary) problems.push(`Thiếu nhịp: ${fmtBeats(max)} trong khi nhịp ${m.time} là ${fmtBeats(expected)}`);
    }
  }
  return problems;
}

export function fmtBeats(q) {
  // in quarter-note beats ("phách đen"), e.g. 2, 1,5, 0,75
  const r = Math.round(q * 1000) / 1000;
  return String(r).replace('.', ',') + ' phách';
}

// Playback order with repeats and 1st/2nd endings expanded.
export function playOrder(measures, withRepeats = true) {
  const n = measures.length;
  if (!withRepeats) return measures.map((_, i) => ({ m: i, pass: 1 }));
  const order = [];
  let i = 0, start = 0, pass = 1, guard = 0;
  const taken = new Set();
  let afterFine = false, dcTaken = false;
  while (i < n && guard++ < 10000) {
    const m = measures[i];
    if (m.bars.repeatStart && pass === 1) start = i;
    if (m.bars.volta && m.bars.volta !== pass) { i++; continue; }
    if (!m.bars.volta && pass === 2 && i > 0 && measures[i - 1].bars.volta) pass = 1;
    order.push({ m: i, pass });
    if (afterFine && /fine/i.test(m.text)) break;
    if (m.bars.repeatEnd && !taken.has(i)) { taken.add(i); pass = 2; i = start; continue; }
    if (m.bars.repeatEnd && taken.has(i)) pass = 1;
    if (/d\.?\s?c\.?/i.test(m.text) && !dcTaken) { dcTaken = true; afterFine = true; i = 0; start = 0; pass = 1; taken.clear(); continue; }
    i++;
  }
  return order;
}

// song.parts: [{ name, from: [[staffInSystem, 'upper'|'lower'], ...] }]
export function buildScore(song, opts = {}) {
  const measures = flatten(song);
  const carry = new Map();
  measures.forEach((m, idx) => {
    m.info = measurePitches(m, carry);
    carry.clear();
    // a tie into the next measure keeps the accidental of the tied note
    m.info.forEach((st, k) => {
      for (const which of ['upper', 'lower']) {
        const last = st[which][st[which].length - 1];
        if (last && last.tie) for (const nt of last.notes) carry.set(`${k}:${which}:${nt.dia}`, nt.alter);
      }
    });
    m.len = Math.max(0, ...m.info.flatMap(st => [st.upper.total || 0, st.lower.total || 0]));
    if (!m.len) m.len = timeLen(m.time) || 2;
  });
  markFreeMeter(measures);
  measures.forEach((m, idx) => { m.problems = checkMeasure(m, m.info, idx, measures); });

  // unused / unknown heads
  const issues = [];
  song.pages.forEach((page, pi) => {
    const used = new Set();
    for (const sys of page.read || []) for (const m of sys?.measures || []) for (const st of m.staves || [])
      for (const which of ['upper', 'lower']) { const l = st[which]; if (Array.isArray(l)) for (const e of l) for (const id of e.n || []) used.add(id); }
    const ignored = new Set(page.ignored || []);
    const readSys = new Set((page.read || []).map((r, i) => r ? i : -1).filter(i => i >= 0));
    const unused = page.omr.heads.filter(h => !used.has(h.id) && !ignored.has(h.id) && readSys.has(h.system));
    if (unused.length) issues.push({ page: pi, kind: 'unused', ids: unused.map(h => h.id) });
  });

  const order = playOrder(measures, opts.repeats !== false);
  let t = 0;
  const timeline = order.map((o, k) => { const r = { ...o, k, start: t, len: measures[o.m].len }; t += measures[o.m].len; return r; });
  const total = t;

  const parts = (song.parts || []).map((p, pIdx) => {
    const notes = [];
    let open = null; // a tied note waiting for its continuation
    for (const occ of timeline) {
      const m = measures[occ.m];
      for (const [staffK, which] of p.from) {
        const k = Math.min(staffK, m.info.length - 1);
        if (k < 0) continue;
        const st = m.info[k];
        const line = st[which].length ? st[which] : st.upper;
        for (const ev of line) {
          if (ev.rest) { open = null; continue; }
          const top = ev.notes.reduce((a, b) => (b.midi > a.midi ? b : a), ev.notes[0]);
          const start = occ.start + ev.t;
          const heads = ev.notes.map(n => n.id);
          if (open && open.midi === top.midi && Math.abs(open.start + open.dur - start) < 1e-6) {
            open.dur += ev.len;
            open.segs.push({ start, dur: ev.len, page: m.page, heads, measure: occ.m, occ: occ.k });
          } else {
            open = { midi: top.midi, start, dur: ev.len, page: m.page, heads, measure: occ.m, occ: occ.k, segs: [{ start, dur: ev.len, page: m.page, heads, measure: occ.m, occ: occ.k }] };
            notes.push(open);
          }
          if (!ev.tie) open = null;
        }
      }
    }
    notes.sort((a, b) => a.start - b.start);
    return { name: p.name, index: pIdx, notes };
  });

  const timeSig = measures.find(m => m.time)?.time || (measures[0]?.timeFree ? 'tự do' : '4/4');
  return { measures, timeline, total, parts, issues, timeSig, timeGuessed: !!measures[0]?.timeGuessed };
}

// default part layout from the largest system: 2 parts per staff
export function defaultParts(song) {
  let maxStaves = 1;
  for (const p of song.pages) for (const s of p.omr.systems) maxStaves = Math.max(maxStaves, s.length);
  const twoVoices = (k) => song.pages.some(p => (p.read || []).some(sys => sys?.measures?.some(m => {
    const st = m.staves?.[k];
    return st && Array.isArray(st.lower) && st.lower.length && JSON.stringify(st.lower) !== JSON.stringify(st.upper);
  })));
  const parts = [];
  if (maxStaves === 2 && twoVoices(0) && twoVoices(1)) {
    return [['Soprano', 0, 'upper'], ['Alto', 0, 'lower'], ['Tenor', 1, 'upper'], ['Bass', 1, 'lower']].map(([name, k, w]) => ({ name, from: [[k, w]] }));
  }
  // a melody staff with a low staff under it (choir or organ): name the parts by what they sing
  const names = maxStaves === 1 ? [['Bè chính', 'Bè phụ', 'Giai điệu']]
    : maxStaves === 2 ? [['Bè chính', 'Bè phụ', 'Bè chính'], ['Tenor', 'Bass', 'Bè trầm']] : [];
  for (let k = 0; k < maxStaves; k++) {
    const [up, low, one] = names[k] || [`Khuông ${k + 1} – trên`, `Khuông ${k + 1} – dưới`, `Khuông ${k + 1}`];
    if (twoVoices(k)) {
      parts.push({ name: up, from: [[k, 'upper']] });
      parts.push({ name: low, from: [[k, 'lower']] });
    } else parts.push({ name: one, from: [[k, 'upper']] });
  }
  return parts;
}
