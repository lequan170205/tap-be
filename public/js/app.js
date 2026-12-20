import { readPage, quality } from './omr.js';
import { buildScore, defaultParts, evLen, spellNote } from './score.js';
import { Player } from './player.js';
import { readSystem } from './reader.js';
import { pageMasks, readSongSteps, rereadLocal } from './localread.js';
import * as cloud from './cloud.js';
import * as kho from './kho.js';

{
const $ = (id) => document.getElementById(id);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const buzz = () => { try { navigator.vibrate?.(6); } catch (e) { /* not supported */ } };
// paints the filled part of a slider
const fillRange = (r) => { const lo = Number(r.min || 0), hi = Number(r.max || 100); r.style.setProperty('--p', `${(Number(r.value) - lo) / ((hi - lo) || 1) * 100}%`); };
const SVGNS = 'http://www.w3.org/2000/svg';
const COLORS4 = ['#d6336c', '#e8590c', '#1971c2', '#2f9e44', '#7048e8', '#0c8599', '#ae3ec9', '#5c940d'];
const COLORS2 = ['#d6336c', '#1971c2'];
const SOLF = ['Đô', 'Đô♯', 'Rê', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'Si♭', 'Si'];
const DNAME = { '1': 'tròn', '2': 'trắng', '4': 'đen', '8': 'móc đơn', '16': 'móc kép', '32': 'móc ba' };
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const solf = (midi) => SOLF[((midi % 12) + 12) % 12];
const solfOct = (midi) => solf(midi) + (Math.floor(midi / 12) - 1);
// the written name (La♭, not Sol♯), from the staff position and its accidental
const noteName = (n, tr = 0, oct = false) => {
  if (!Number.isFinite(n.dia)) return oct ? solfOct(n.midi + tr) : solf(n.midi + tr);
  const s = spellNote(n.dia, n.alter, n.key, tr);
  return oct ? s.name + s.oct : s.name;
};

const state = {
  song: null, key: null, score: null, canvases: [],
  mix: { focus: null, others: 0.3, minus: false, vol: [], mute: [] },
  labels: false, edit: false, loopPick: null, loopM: null, transpose: 0,
  headEls: [], mboxEls: [], phEls: [], onsets: [], segs: [], activeEls: new Map(), lastSys: null,
  abort: null,
  remote: null,            // song from the shared library { id, mine, dirty }, or from a song book { kho, dirty }
  cloud: { library: false, ai: false },
};
const player = new Player();
// Sheets are read on this device (omr.js + localread.js): no AI, no server, no cost.
// AI is only an extra "read again" choice, where it is on: inside Claude (Claude's own
// sample()) or on a server that set it up (/api/read).
const IN_CLAUDE = !!(window.claude && typeof window.claude.use === 'function');
const cloudP = cloud.initCloud();
let samplePromise = null;
const getSample = () => (samplePromise ||= IN_CLAUDE ? window.claude.use('sample').catch(() => null) : cloudP.then(c => (c.ai ? cloud.sample : null)));
const aiAvailable = () => IN_CLAUDE || state.cloud.ai;
const SAMPLES = {
  maranatha: { title: 'Maranatha (ĐK)', parts: ['Soprano', 'Alto', 'Tenor', 'Bass'] },
  'troi-cao': { title: 'Trời cao (Duy Tân)', parts: ['Bè chính', 'Bè phụ'] },
};

const partColor = (i) => (state.song?.parts?.length || 0) <= 2 ? COLORS2[i % 2] : COLORS4[i % COLORS4.length];

// ---------------- persistence ----------------
function saveLocal() {
  if ((state.key === 'cloud' || state.key === 'kho') && state.remote && !state.remote.dirty) { state.remote.dirty = true; updateCloudBar(); }
  if (state.key !== 'local') return;
  try { localStorage.setItem('tapbe:song', JSON.stringify(state.song)); } catch (e) { /* too big or unavailable */ }
}
function loadLocal() {
  try { const s = localStorage.getItem('tapbe:song'); return s ? JSON.parse(s) : null; } catch (e) { return null; }
}

// ---------------- song lifecycle ----------------
async function loadSample(key) {
  const r = await fetch(`samples/${key}.json`);
  if (!r.ok) throw new Error('Không tải được bài mẫu');
  const song = await r.json();
  song.pages.forEach(p => { p.ignored ||= []; });
  state.canvases = [];
  setSong(song, key);
}

function setSong(song, key, opts = {}) {
  player.stop();
  setPlayIcon(false);
  state.song = song; state.key = key;
  state.remote = opts.remote || null;
  setView('practice');
  const n = song.parts?.length || 0;
  if (!opts.keepMix) state.mix = { focus: null, others: state.mix.others, minus: false, vol: Array(n).fill(1), mute: Array(n).fill(false) };
  $('songTitle').value = song.title || '';
  if (song.tempo && !opts.keepTempo) setTempo(song.tempo);
  clearLoop();
  rebuild();
  renderSheet();
  renderParts();
  document.querySelectorAll('[data-sample]').forEach(b => b.classList.toggle('on', b.dataset.sample === key));
  updateCloudBar();
  snapshot();
}

function rebuild() {
  const song = state.song;
  if (!song) return;
  while (state.mix.vol.length < song.parts.length) { state.mix.vol.push(1); state.mix.mute.push(false); }
  state.score = buildScore(song, { repeats: $('repeats').checked });
  computeGeometry();
  player.setScore(state.score);
  applyLevels();
  renderIssues();
}

function computeGeometry() {
  const { score, song } = state;
  score.measures.forEach((m, i) => {
    const omr = song.pages[m.page].omr, sp = omr.sp;
    const staffIds = omr.systems[m.system];
    const st0 = omr.staves[staffIds[0]], stN = omr.staves[staffIds[staffIds.length - 1]];
    const xs = [];
    for (const st of m.raw.staves || []) for (const w of ['upper', 'lower']) if (Array.isArray(st[w])) for (const e of st[w]) for (const id of e.n || []) { const h = m.heads.get(id); if (h) xs.push(h.x); }
    const bars = omr.barlines.filter(b => b.system === m.system).map(b => b.x).sort((a, b) => a - b);
    const left = Math.min(...staffIds.map(k => omr.staves[k].x0)), right = Math.max(...staffIds.map(k => omr.staves[k].x1));
    let x0, x1;
    if (xs.length) {
      const mn = Math.min(...xs), mx = Math.max(...xs);
      const before = bars.filter(b => b < mn - sp * 0.6), after = bars.filter(b => b > mx + sp * 0.6);
      x0 = before.length ? before[before.length - 1] : Math.max(left, mn - 2 * sp);
      x1 = after.length ? after[0] : Math.min(right, mx + 2 * sp);
    } else {
      const prev = score.measures[i - 1];
      x0 = prev && prev.page === m.page && prev.system === m.system ? prev.geo.x1 : left;
      const after = bars.filter(b => b > x0 + sp);
      x1 = after.length ? after[0] : right;
    }
    m.geo = { x0, x1, y0: st0.top - 2.2 * sp, y1: stN.bottom + 2.2 * sp };
  });
  // onsets for the playhead
  const on = new Map();
  for (const occ of score.timeline) {
    const m = score.measures[occ.m];
    on.set(occ.start, { start: occ.start, page: m.page, system: m.system, x: m.geo.x0 + 0.8 * song.pages[m.page].omr.sp, m: occ.m, bar: true });
  }
  state.segs = score.parts.map(p => {
    const segs = [];
    for (const n of p.notes) for (const s of n.segs) segs.push(s);
    segs.sort((a, b) => a.start - b.start);
    for (const s of segs) {
      const page = song.pages[s.page];
      const hx = s.heads.map(id => page.omr.heads.find(h => h.id === id)?.x).filter(Number.isFinite);
      if (!hx.length) continue;
      const x = hx.reduce((a, b) => a + b, 0) / hx.length;
      const m = score.measures[s.measure];
      const cur = on.get(s.start);
      if (!cur || cur.bar || x < cur.x) on.set(s.start, { start: s.start, page: s.page, system: m.system, x, m: s.measure });
    }
    return segs;
  });
  state.onsets = [...on.values()].sort((a, b) => a.start - b.start);
}

// ---------------- sheet rendering ----------------
function el(tag, attrs = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function headParts() {
  // (page,id) -> [part indexes], plus midi per head
  const { score, song } = state;
  const parts = new Map(), midi = new Map();
  score.measures.forEach((m) => {
    m.info.forEach((st, k) => {
      const key = (m.staves[Math.min(k, m.staves.length - 1)] || {}).key || 0;
      for (const which of ['upper', 'lower']) for (const ev of st[which]) for (const n of ev.notes) midi.set(`${m.page}:${n.id}`, { midi: n.midi, dia: n.dia, alter: n.alter, key });
    });
  });
  song.parts.forEach((p, pi) => {
    for (const m of score.measures) for (const [k0, which] of p.from) {
      const k = Math.min(k0, m.info.length - 1);
      if (k < 0) continue;
      const line = m.info[k][which].length ? m.info[k][which] : m.info[k].upper;
      for (const ev of line) for (const n of ev.notes) {
        const key = `${m.page}:${n.id}`;
        if (!parts.has(key)) parts.set(key, []);
        if (!parts.get(key).includes(pi)) parts.get(key).push(pi);
      }
    }
  });
  return { parts, midi };
}

function renderSheet() {
  const sheet = $('sheet');
  sheet.textContent = '';
  const { song, score } = state;
  state.headEls = []; state.mboxEls = []; state.phEls = []; state.activeEls.clear(); state.lastSys = null;
  if (!song) return;
  if (song.kho) {
    const p = document.createElement('p');
    p.className = 'songmeta';
    p.textContent = [song.kho.author, song.kho.section, `${song.kho.book}, trang ${song.kho.page}`].filter(Boolean).join(' · ') + (song.kho.star ? ' · bài chưa được đối chiếu với bản in của tác giả' : '');
    sheet.appendChild(p);
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = 'Chạm vào một ô nhịp để nghe từ chỗ đó.';
  sheet.appendChild(hint);
  const hp = headParts();
  const unused = new Set();
  for (const iss of score.issues) if (iss.kind === 'unused') for (const id of iss.ids) unused.add(`${iss.page}:${id}`);
  song.pages.forEach((page, pi) => {
    const omr = page.omr, sp = omr.sp;
    const div = document.createElement('div');
    div.className = 'page' + (state.labels ? ' labels' : '');
    const img = document.createElement('img');
    if (/^https?:/.test(page.src)) img.crossOrigin = 'anonymous';
    img.src = page.src; img.alt = `Trang ${pi + 1} của bản nhạc`;
    img.width = omr.W; img.height = omr.H;
    const svg = el('svg', { viewBox: `0 0 ${omr.W} ${omr.H}`, preserveAspectRatio: 'none' });
    const gM = el('g'), gH = el('g'), gL = el('g');
    score.measures.forEach((m, mi) => {
      if (m.page !== pi) return;
      const g = m.geo;
      const r = el('rect', { x: g.x0, y: g.y0, width: Math.max(4, g.x1 - g.x0), height: g.y1 - g.y0, rx: 6, class: 'mbox' + (m.problems.length ? ' bad' : ''), 'data-m': mi });
      const t = el('title'); t.textContent = `Ô nhịp ${mi + 1}` + (m.problems.length ? ': ' + m.problems.join('; ') : '');
      r.appendChild(t);
      gM.appendChild(r);
      state.mboxEls[mi] = r;
      const num = el('text', { x: g.x0 + 4, y: g.y0 + 0.2 * sp, class: 'mnum' });
      num.textContent = mi + 1;
      gL.appendChild(num);
    });
    const map = new Map();
    for (const h of omr.heads) {
      const key = `${pi}:${h.id}`;
      const ps = hp.parts.get(key) || [];
      const isUnused = unused.has(key);
      if (!ps.length && !isUnused) continue;
      const color = ps.length ? partColor(ps[0]) : '#c92a2a';
      const c = el('ellipse', { cx: h.x, cy: h.y, rx: sp * 0.78, ry: sp * 0.62, class: 'hd' + (isUnused ? ' unused' : ''), stroke: color });
      gH.appendChild(c);
      map.set(h.id, c);
      const pn = hp.midi.get(key);
      if (pn !== undefined) {
        const lb = el('text', { x: h.x + sp * 0.8, y: h.y + sp * 1.55, class: 'lbl', fill: color, 'font-size': Math.round(sp * 1.15) });
        lb.textContent = noteName(pn, state.transpose);
        gL.appendChild(lb);
      }
    }
    const ph = el('line', { class: 'ph', x1: -10, x2: -10, y1: 0, y2: 0, visibility: 'hidden' });
    svg.append(gM, gH, gL, ph);
    state.headEls[pi] = map;
    state.phEls[pi] = ph;
    svg.addEventListener('click', (e) => {
      const r = e.target.closest('.mbox');
      if (r) onMeasureClick(+r.dataset.m);
    });
    div.append(img, svg);
    sheet.appendChild(div);
  });
  for (const x of song.extra || []) {
    if (!okSrc(x.src)) continue;
    const div = document.createElement('div');
    div.className = 'page extra';
    const img = document.createElement('img');
    img.alt = 'Phần lời của bài'; img.loading = 'lazy';
    img.onload = () => {
      div.style.aspectRatio = `${img.naturalWidth} / ${Math.round(img.naturalHeight * (x.y1 - x.y0))}`;
      img.style.marginTop = `${(-x.y0 * img.naturalHeight / img.naturalWidth * 100).toFixed(3)}%`;
    };
    img.src = x.src;
    div.appendChild(img);
    sheet.appendChild(div);
  }
  paintLoop();
  onTick(player.pos, true);
}

function setLabels(on) {
  state.labels = on;
  $('labelsBtn').setAttribute('aria-pressed', on);
  $('labelsBtn').classList.toggle('on', on);
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('labels', on));
}

// ---------------- playback view ----------------
function findOcc(pos) {
  const tl = state.score.timeline;
  let lo = 0, hi = tl.length - 1, ans = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (tl[mid].start <= pos + 1e-9) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return tl[ans];
}

function onTick(pos, live) {
  const sc = state.score;
  if (!sc || !state.song || !sc.timeline.length) return;
  const occ = findOcc(pos);
  const passes = sc.timeline.filter(o => o.m === occ.m).length;
  if (!state.seeking) $('posN').textContent = `${occ.m + 1}/${sc.measures.length}` + (passes > 1 && occ.pass > 1 ? ' · lần 2' : '');
  if (!state.seeking) { const sk = $('seek'); sk.value = sc.total ? Math.round(pos / sc.total * 1000) : 0; fillRange(sk); }
  // active heads
  const want = new Map();
  const lv = levels();
  state.segs.forEach((segs, pi) => {
    if (!player.playing) return;
    let lo = 0, hi = segs.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (segs[mid].start <= pos + 1e-9) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    if (ans < 0) return;
    const s = segs[ans];
    if (pos >= s.start + s.dur - 0.02) return;
    for (const id of s.heads) {
      const e = state.headEls[s.page]?.get(id);
      if (e && !want.has(e)) want.set(e, { color: partColor(pi), dim: lv[pi] < 0.5 });
    }
  });
  for (const [e] of state.activeEls) if (!want.has(e)) { e.classList.remove('on'); e.style.fill = ''; e.style.opacity = ''; }
  for (const [e, v] of want) {
    e.classList.add('on');
    e.style.fill = v.color + (v.dim ? '40' : '8c');
    e.style.opacity = v.dim ? '.6' : '1';
  }
  state.activeEls = want;
  // playhead
  const on = state.onsets;
  let lo = 0, hi = on.length - 1, k = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (on[mid].start <= pos + 1e-9) { k = mid; lo = mid + 1; } else hi = mid - 1; }
  const cur = on[k];
  if (!cur) return;
  const nxt = on[k + 1];
  let x = cur.x;
  const m = sc.measures[cur.m];
  if (nxt && nxt.page === cur.page && nxt.system === cur.system && nxt.x > cur.x) x = cur.x + (nxt.x - cur.x) * Math.min(1, (pos - cur.start) / (nxt.start - cur.start));
  state.phEls.forEach((ph, pi) => {
    if (pi !== cur.page) { ph.setAttribute('visibility', 'hidden'); return; }
    ph.setAttribute('visibility', 'visible');
    ph.setAttribute('x1', x); ph.setAttribute('x2', x);
    ph.setAttribute('y1', m.geo.y0); ph.setAttribute('y2', m.geo.y1);
  });
  const sysKey = cur.page + ':' + cur.system;
  if (player.playing && sysKey !== state.lastSys) {
    state.lastSys = sysKey;
    const ph = state.phEls[cur.page];
    const r = ph?.getBoundingClientRect();
    const top = $('nav').getBoundingClientRect().bottom, bottom = document.querySelector('footer').getBoundingClientRect().top;
    if (r && (r.top < top + 8 || r.bottom > bottom - 12)) {
      const box = state.mboxEls[cur.m]?.getBoundingClientRect();
      if (box) scrollBy({ top: box.top - top - Math.min(innerHeight * 0.16, 100), behavior: reduced() ? 'auto' : 'smooth' });
    }
  }
}
player.onTick = onTick;
player.onEnd = () => setPlayIcon(false);

function setPlayIcon(playing) {
  $('playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  $('playBtn').setAttribute('aria-label', playing ? 'Tạm dừng' : 'Phát');
}

async function togglePlay() {
  if (!state.score) return;
  if (player.playing) { player.pause(); setPlayIcon(false); }
  else { setPlayIcon(true); await player.play(); }
}

// ---------------- mixer ----------------
function levels() {
  const { mix, song } = state;
  return song.parts.map((_, i) => {
    const base = mix.mute[i] ? 0 : mix.vol[i];
    if (mix.focus === null) return base;
    if (i === mix.focus) return mix.minus ? 0 : base;
    return base * mix.others;
  });
}
function applyLevels() { if (state.song) player.setLevels(levels()); }

function renderParts() {
  const { song, mix } = state;
  const seg = $('focusSeg');
  seg.textContent = '';
  const mk = (label, idx, color) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', mix.focus === idx);
    if (color) { const d = document.createElement('span'); d.className = 'dot'; d.style.background = color; b.appendChild(d); b.style.setProperty('--c', color); }
    b.appendChild(document.createTextNode(label));
    b.addEventListener('click', () => { if (mix.focus !== idx) buzz(); mix.focus = idx; renderParts(); applyLevels(); snapshot(); });
    seg.appendChild(b);
  };
  mk('Tất cả', null, null);
  song.parts.forEach((p, i) => mk(p.name, i, partColor(i)));
  // the selection pill slides to the chosen voice
  seg.style.setProperty('--n', song.parts.length + 1);
  seg.style.setProperty('--i', mix.focus === null ? 0 : mix.focus + 1);
  if (!seg.classList.contains('anim')) requestAnimationFrame(() => requestAnimationFrame(() => seg.classList.add('anim')));
  const chosen = mix.focus !== null && song.parts[mix.focus];
  $('focusOpts').hidden = !chosen; $('focusHint').hidden = !!chosen;
  if (chosen) $('focusHead').textContent = `Bè của tôi: ${chosen.name}`;
  $('others').value = Math.round(mix.others * 100); fillRange($('others'));
  $('othersV').textContent = Math.round(mix.others * 100) + '%';
  $('minus').checked = mix.minus;
  const mixer = $('mixer');
  mixer.textContent = '';
  song.parts.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'prt' + (mix.mute[i] ? ' muted' : '');
    const v = Math.round(mix.vol[i] * 100);
    row.innerHTML = `<span class="dot" style="background:${partColor(i)}"></span><input type="text" id="pn${i}" aria-label="Tên bè ${i + 1}" value="${esc(p.name)}"><input type="range" min="0" max="100" value="${v}" aria-label="Âm lượng ${esc(p.name)}"><span class="pv">${v}%</span><button class="btn small${mix.mute[i] ? ' on' : ''}" id="pm${i}" aria-pressed="${mix.mute[i]}" aria-label="${mix.mute[i] ? 'Bật lại' : 'Tắt'} ${esc(p.name)}">${mix.mute[i] ? 'Bật' : 'Tắt'}</button>`;
    row.querySelector('input[type=text]').addEventListener('change', (e) => { p.name = e.target.value.trim() || p.name; renderParts(); saveLocal(); });
    row.querySelector('button').addEventListener('click', () => { mix.mute[i] = !mix.mute[i]; renderParts(); applyLevels(); });
    row.querySelector('input[type=range]').addEventListener('input', (e) => { mix.vol[i] = e.target.value / 100; row.querySelector('.pv').textContent = e.target.value + '%'; applyLevels(); });
    fillRange(row.querySelector('input[type=range]'));
    mixer.appendChild(row);
  });
}

// ---------------- issues ----------------
function renderIssues() {
  const { score, song } = state;
  const heads = song.pages.reduce((a, p) => a + p.omr.heads.length, 0);
  const sysCount = song.pages.reduce((a, p) => a + p.omr.systems.length, 0);
  const read = song.pages.reduce((a, p) => a + (p.read || []).filter(Boolean).length, 0);
  $('stat').innerHTML = `<span><b>${heads}</b> nốt</span><span><b>${score.measures.length}</b> ô nhịp</span><span>nhịp <b>${esc(score.timeSig)}</b>${score.timeGuessed ? ' (đoán)' : ''}</span><span><b>${song.parts.length}</b> bè</span>`;
  const ul = $('issues');
  ul.textContent = '';
  const items = [];
  song.pages.forEach((p, pi) => p.omr.systems.forEach((_, si) => {
    if (!p.read?.[si]) items.push({ text: `Hệ khuông ${si + 1}${song.pages.length > 1 ? ` (trang ${pi + 1})` : ''} chưa đọc được${p.errors?.[si] ? ': ' + String(p.errors[si]).replace(/\.+$/, '') : ''}. Bấm để đọc lại.`, act: () => rereadSystem(pi, si) });
  }));
  score.measures.forEach((m, i) => { if (m.problems.length) items.push({ text: `Ô nhịp ${i + 1}: ${m.problems.join('; ')}`, act: () => { showMeasure(i); if (state.edit) openEditor(i); } }); });
  for (const iss of score.issues) if (iss.kind === 'unused') items.push({ text: `${iss.ids.length} nốt chưa thuộc bè nào (khoanh đỏ đứt nét)${song.pages.length > 1 ? `, trang ${iss.page + 1}` : ''}.`, act: () => setLabels(true) });
  if (!items.length && read === sysCount) {
    const li = document.createElement('li'); li.className = 'ok';
    li.textContent = 'Mọi ô nhịp đều khớp nhịp. Hãy nghe thử từng bè để chắc chắn.';
    ul.appendChild(li);
  }
  for (const it of items) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.textContent = it.text;
    b.addEventListener('click', it.act);
    li.appendChild(b); ul.appendChild(li);
  }
}

function showMeasure(i) {
  const r = state.mboxEls[i];
  if (!r) return;
  r.classList.add('sel');
  setTimeout(() => r.classList.remove('sel'), 1800);
  const box = r.getBoundingClientRect();
  scrollBy({ top: box.top - innerHeight * 0.3, behavior: reduced() ? 'auto' : 'smooth' });
}

// ---------------- measure clicks, loop ----------------
function onMeasureClick(mi) {
  const sc = state.score;
  if (state.edit) { openEditor(mi); return; }
  if (state.loopPick !== null) {
    if (state.loopPick === -1) { state.loopPick = mi; $('loopNote').textContent = 'Bấm ô nhịp kết thúc'; paintLoop(mi, mi); return; }
    const a = Math.min(state.loopPick, mi), b = Math.max(state.loopPick, mi);
    const oa = sc.timeline.find(o => o.m === a);
    const ob = sc.timeline.find(o => o.m === b && o.k >= oa.k) || sc.timeline.find(o => o.m === b);
    player.loop = { a: oa.start, b: ob.start + ob.len };
    state.loopM = [a, b];
    state.loopPick = null;
    $('loopNote').textContent = `Đang lặp ô ${a + 1}–${b + 1}`;
    paintLoop();
    player.seek(oa.start);
    return;
  }
  const occ = sc.timeline.find(o => o.m === mi);
  if (occ) player.seek(occ.start);
}

function paintLoop(a, b) {
  const rng = a !== undefined ? [a, b] : state.loopM;
  state.mboxEls.forEach((r, i) => r && r.classList.toggle('loop', !!rng && i >= rng[0] && i <= rng[1]));
}
function clearLoop() {
  player.loop = null; state.loopM = null; state.loopPick = null;
  $('loopBtn').setAttribute('aria-pressed', 'false'); $('loopBtn').classList.remove('on');
  $('loopNote').textContent = '';
  paintLoop();
}

// ---------------- tempo / transpose ----------------
function setTempo(b) {
  b = Math.max(30, Math.min(180, Math.round(b)));
  player.setTempo(b);
  $('tempo').value = b; fillRange($('tempo')); $('tempoV').textContent = b; $('tempoB').textContent = b;
  if (state.song) state.song.tempo = b;
  practiceSum();
}
function practiceSum() {
  const t = state.transpose;
  $('practiceSum').textContent = [`${player.bpm} nhịp/phút`, t ? `${t > 0 ? '+' : '−'}${Math.abs(t)} nửa cung` : '', player.timbre === 'organ' ? 'tiếng ngân' : 'piano'].filter(Boolean).join(' · ');
}
function setTranspose(t) {
  state.transpose = Math.max(-12, Math.min(12, t));
  player.transpose = state.transpose;
  $('trV').textContent = state.transpose === 0 ? 'Giữ nguyên' : (state.transpose > 0 ? '+' : '−') + Math.abs(state.transpose) + ' nửa cung';
  practiceSum();
  if (state.song) renderSheet();
}

// ---------------- uploads ----------------
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
function progress(msg, frac) {
  $('progress').hidden = false;
  if (msg) $('pmsg').textContent = msg;
  if (frac !== undefined) $('pbar').style.width = Math.round(frac * 100) + '%';
}
function hideProgress() { $('progress').hidden = true; }
function loadingMsg(t) { const e = $('sheet').querySelector('.empty'); if (e) e.textContent = t; }
function showError(msg) {
  const sheet = $('sheet');
  const p = document.createElement('p');
  p.className = 'err'; p.textContent = msg;
  sheet.prepend(p);
  p.scrollIntoView({ block: 'center' });
}

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Không tải được ' + src)); document.head.appendChild(s); });
}
async function pdfCanvases(file) {
  const base = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  if (!window.pdfjsLib) { await loadScript(base + 'pdf.min.js'); await loadScript(base + 'pdf.worker.min.js'); }
  const lib = window.pdfjsLib;
  lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const out = [];
  for (let i = 1; i <= Math.min(doc.numPages, 12); i++) {
    progress(`Đang mở trang PDF ${i}/${doc.numPages}…`);
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 3 });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    out.push(c);
  }
  return out;
}
async function imageCanvas(file) {
  const bmp = await createImageBitmap(file);
  let w = bmp.width, h = bmp.height;
  const f = Math.min(1, 3200 / Math.max(w, h));
  w = Math.round(w * f); h = Math.round(h * f);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  return c;
}
function stripOmr(res) {
  const { W, H, sp, staves, systems, heads, barlines, rotated, scaled } = res;
  return { W, H, sp, staves, systems, heads, barlines, rotated, scaled };
}
async function pageCanvas(pi) {
  if (state.canvases[pi]) return state.canvases[pi];
  const img = new Image();
  if (/^https?:/.test(state.song.pages[pi].src)) img.crossOrigin = 'anonymous';
  img.src = state.song.pages[pi].src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = state.song.pages[pi].omr.W; c.height = state.song.pages[pi].omr.H;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  state.canvases[pi] = c;
  return c;
}

function aiError(e) {
  if (e?.fromServer) return e.message;
  if (e?.code === 'not_granted') return 'Bạn chưa cho phép trang này dùng AI, nên chưa đọc được trường độ và bè.';
  if (e?.code === 'rate_limited') return 'AI đang quá tải hoặc đã hết lượt dùng. Hãy thử lại sau ít phút.';
  return e?.message || String(e);
}

function ctxAfter(json, prev) {
  const staves = (json.staves || []).map((s, k) => ({ clef: s.clef || prev?.staves?.[k]?.clef || 'G', key: Number.isFinite(s.key) ? s.key : (prev?.staves?.[k]?.key ?? 0) }));
  const last = json.measures?.[json.measures.length - 1];
  const openTies = !!last?.staves?.some(st => ['upper', 'lower'].some(w => Array.isArray(st[w]) && st[w][st[w].length - 1]?.tie));
  return { staves, time: json.time || prev?.time || null, openTies };
}

async function handleFiles(files) {
  files = files.filter(f => /^image\//.test(f.type) || f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (!files.length) return;
  if (state.remote?.dirty && !confirm('Bài đang mở có thay đổi chưa lưu. Vẫn mở bản nhạc mới?')) return;
  setView('practice');
  if (!IN_CLAUDE) history.pushState(null, '', '?draft=1');
  player.stop(); setPlayIcon(false);
  try {
    progress('Đang mở tệp…', 0.02);
    $('ptitle').textContent = 'Đang đọc bản nhạc';
    const raw = [];
    for (const f of files) {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) raw.push(...await pdfCanvases(f));
      else raw.push(await imageCanvas(f));
    }
    await readCanvases(raw, { title: files[0].name.replace(/\.[^.]+$/, '') }, 'local');
  } catch (e) {
    showError('Có lỗi khi đọc bản nhạc: ' + (e?.message || e));
    hideProgress();
  }
}

// Finds staves and notes on each picture, then reads rhythm and parts, all on this device.
async function readCanvases(raw, base, key, opts = {}) {
  const ctrl = new AbortController();
  state.abort = ctrl;
  try {
    const pages = [], canvases = [], masks = [], skipped = [];
    for (let i = 0; i < raw.length; i++) {
      progress(`Đang tìm khuông và đầu nốt (trang ${i + 1}/${raw.length})…`, 0.05 + 0.1 * i / raw.length);
      await nextFrame();
      if (ctrl.signal.aborted) return;
      const res = readPage(raw[i]);
      const q = quality(res);
      if (!q.ok) { skipped.push(`Trang ${i + 1}: ${q.reason}`); continue; }
      canvases.push(res.canvas);
      masks.push(res.masks);
      pages.push({ src: res.canvas.toDataURL('image/jpeg', 0.9), omr: stripOmr(res), read: [], ignored: [], errors: {} });
    }
    if (!pages.length) { hideProgress(); renderSheet(); showError(skipped.join(' ') || 'Không đọc được tệp này.'); return; }
    const song = { ...base, tempo: player.bpm, pages, parts: [] };
    state.canvases = canvases;
    setSong(song, key, { keepTempo: true, remote: opts.remote });
    if (skipped.length) showError(skipped.join(' '));
    const total = pages.reduce((a, p) => a + p.omr.systems.length, 0);
    progress('Đang đọc trường độ và bè…', 0.15);
    await nextFrame();
    // the masks of a page are dropped once read
    const steps = readSongSteps(pages, (pi) => { const m = pageMasks(canvases[pi], pages[pi].omr, masks[pi]); masks[pi] = null; return m; });
    let results;
    for (;;) {
      if (ctrl.signal.aborted) break;
      const st = steps.next();
      if (st.done) { results = st.value; break; }
      $('ptitle').textContent = `Đang đọc hệ khuông ${Math.min(st.value.done + 1, total)}/${total}`;
      progress('Đang đọc trường độ và bè…', 0.15 + 0.85 * st.value.done / total);
      await nextFrame();
    }
    if (!results) return;
    for (const { pi, si, r } of results) {
      const page = pages[pi];
      page.read[si] = r.json;
      page.ignored.push(...r.notNotes);
      delete page.errors[si];
    }
    song.parts = defaultParts(song);
    setSong(song, key, { keepTempo: true, remote: opts.remote });
    if (key === 'local') saveLocal();
  } catch (e) {
    showError('Có lỗi khi đọc bản nhạc: ' + (e?.message || e));
  } finally {
    hideProgress();
    state.abort = null;
  }
}

// A song of a song book bundled with the site: its notes come read ahead from the book's PDF,
// or, for the few songs without that reading, its pages are read now, on this device.
async function openKho(ref) {
  const m = /^([a-z]+)-(\d+)$/.exec(ref || '');
  if (!m || !kho.bookOf(m[1])) throw new Error('Đường dẫn bài hát không đúng.');
  player.stop(); setPlayIcon(false);
  setView('practice');
  $('sheet').innerHTML = '<div class="empty">Đang mở bài…</div>';
  const book = await kho.loadBook(m[1]);
  const s = book.byId.get(m[2]);
  if (!s) throw new Error('Không tìm thấy bài này trong tuyển tập.');
  $('songTitle').value = s.t;
  document.title = `${s.t} · Tập bè`;
  $('ptitle').textContent = s.t;
  loadingMsg('Đang tải trang nhạc…');
  const raw = await kho.songCanvases(book, s, (i, n) => loadingMsg(n > 1 ? `Đang tải trang nhạc ${i + 1}/${n}…` : 'Đang tải trang nhạc…'));
  const base = { title: s.t, kho: { ref, author: s.a || '', section: s.sec, page: s.n, book: book.name, star: !!s.u }, extra: kho.extraPages(book, s) };
  const remote = { kho: ref, mine: false, dirty: false };
  // most songs come with their notes already read from the book's own file: exact, and instant
  const pre = await kho.songReading(book, s);
  if (pre?.pages?.length) {
    try {
      const pages = [], canvases = [];
      for (const p of pre.pages) {
        const c = raw[p.seg];
        if (!c) continue;
        canvases.push(c);
        pages.push({ src: c.toDataURL('image/jpeg', 0.9), omr: p.omr, read: p.read, ignored: p.ignored || [], errors: {}, pre: p.seg });
      }
      const song = { ...base, tempo: player.bpm, pages, parts: [] };
      song.parts = defaultParts(song);
      state.canvases = canvases;
      setSong(song, 'kho', { keepTempo: true, remote });
      return;
    } catch (e) { console.warn('bundled reading not used', e); }
  }
  await readCanvases(raw, base, 'kho', { remote });
}

// Reads one system again: on this device (back to what the page showed, dropping edits),
// or with AI when asked and AI is on here.
async function rereadSystem(pi, si, { ai = false } = {}) {
  const song = state.song, page = song.pages[pi];
  const sample = ai ? await getSample() : null;
  if (ai && !sample) { showError(IN_CLAUDE ? 'Ở chế độ xem này trang không gọi được AI.' : 'Trang này không bật AI. Bản nhạc vẫn được đọc ngay trên máy bạn.'); return; }
  const ctrl = new AbortController();
  state.abort = ctrl;
  $('ptitle').textContent = `Đang đọc lại hệ khuông ${si + 1}`;
  progress(ai ? 'AI đang đọc trường độ và bè…' : 'Đang đọc trường độ và bè…', 0.2);
  try {
    // context from the systems before it
    let ctx = null, volta = 0;
    for (let p = 0; p <= pi; p++) for (let s = 0; s < song.pages[p].omr.systems.length; s++) {
      if (p === pi && s >= si) break;
      const rd = song.pages[p].read?.[s];
      if (!rd) continue;
      ctx = ctxAfter(rd, ctx);
      const lastM = rd.measures?.[rd.measures.length - 1];
      volta = lastM?.bars?.volta && !lastM.bars.repeatEnd ? lastM.bars.volta : 0;
    }
    const pre = !sample && Number.isInteger(page.pre) && song.kho ? await kho.songReading(await kho.loadBook(song.kho.ref.split('-')[0]), { i: song.kho.ref.split('-')[1] }) : null;
    const prePage = pre?.pages?.find(p => p.seg === page.pre);
    if (prePage?.read?.[si]) {
      page.read[si] = JSON.parse(JSON.stringify(prePage.read[si]));
      const sysHeads = new Set(page.omr.heads.filter(h => h.system === si).map(h => h.id));
      page.ignored = [...(page.ignored || []).filter(id => !sysHeads.has(id)), ...(prePage.ignored || []).filter(id => sysHeads.has(id))];
      if (page.errors) delete page.errors[si];
      return;
    }
    const canvas = await pageCanvas(pi);
    let r;
    if (sample) {
      r = await readSystem(sample, canvas, page.omr, si, ctx, { signal: ctrl.signal, onStatus: (s) => progress(s, 0.6) });
    } else {
      await nextFrame();
      const lastSystem = pi === song.pages.length - 1 && si === page.omr.systems.length - 1;
      r = rereadLocal(pageMasks(canvas, page.omr), page.omr, si, ctx && { ...ctx, volta }, { lastSystem });
    }
    page.read[si] = r.json;
    page.ignored = [...new Set([...(page.ignored || []), ...r.notNotes])];
    if (page.errors) delete page.errors[si];
    if (!song.parts.length) song.parts = defaultParts(song);
  } catch (e) {
    if (!ctrl.signal.aborted) { page.errors ||= {}; page.errors[si] = aiError(e); }
  } finally {
    hideProgress(); state.abort = null;
    rebuild(); renderSheet(); renderParts(); saveLocal();
  }
}

// ---------------- measure editor ----------------
const ed = { mi: null, sel: null };
function lanesOf(m) {
  const lanes = [];
  (m.raw.staves || []).forEach((st, k) => {
    for (const which of ['upper', 'lower']) {
      const parts = state.song.parts.map((p, i) => ({ p, i })).filter(({ p }) => p.from.some(([kk, w]) => Math.min(kk, m.raw.staves.length - 1) === k && w === which));
      lanes.push({ k, which, parts, same: which === 'lower' && (st.lower === 'same' || !st.lower) });
    }
  });
  return lanes;
}

function openEditor(mi) {
  ed.mi = mi; ed.sel = null;
  renderEditor();
  const d = $('editor');
  if (!d.open) d.showModal();
}

function renderEditor() {
  const m = state.score.measures[ed.mi];
  if (!m) return;
  $('edTitle').textContent = `Ô nhịp ${ed.mi + 1}` + (m.problems.length ? ' · cần kiểm tra' : '');
  const body = $('edBody');
  body.textContent = '';
  // picture of the measure from the page
  const page = state.song.pages[m.page], sp = page.omr.sp;
  const g = m.geo;
  const imgEl = document.querySelectorAll('.page img')[m.page];
  if (imgEl && imgEl.complete) {
    const c = document.createElement('canvas');
    const x0 = Math.max(0, g.x0 - sp), x1 = Math.min(page.omr.W, g.x1 + sp);
    const y0 = Math.max(0, g.y0 - sp), y1 = Math.min(page.omr.H, g.y1 + sp * 2.5);
    c.width = x1 - x0; c.height = y1 - y0;
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    const fx = imgEl.naturalWidth / page.omr.W, fy = imgEl.naturalHeight / page.omr.H;
    x.drawImage(imgEl, x0 * fx, y0 * fy, (x1 - x0) * fx, (y1 - y0) * fy, 0, 0, c.width, c.height);
    // highlight the selected event's heads
    const selIds = selectedEvent()?.e?.n || [];
    for (const id of selIds) {
      const h = page.omr.heads.find(hh => hh.id === id);
      if (!h) continue;
      x.strokeStyle = '#0b7285'; x.lineWidth = 3;
      x.beginPath(); x.ellipse(h.x - x0, h.y - y0, sp * 0.9, sp * 0.75, 0, 0, Math.PI * 2); x.stroke();
    }
    const im = new Image(); im.src = c.toDataURL(); im.className = 'mimg'; im.alt = `Ô nhịp ${ed.mi + 1} trên bản gốc`;
    body.appendChild(im);
  }
  if (m.problems.length) { const p = document.createElement('p'); p.className = 'err'; p.style.marginTop = '10px'; p.textContent = m.problems.join('; '); body.appendChild(p); }
  const info = m.info;
  for (const lane of lanesOf(m)) {
    const div = document.createElement('div'); div.className = 'lane';
    const h4 = document.createElement('h4');
    const names = lane.parts.map(({ p, i }) => `<span class="dot" style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${partColor(i)}"></span>${esc(p.name)}`).join(' ');
    h4.innerHTML = `${names || `Khuông ${lane.k + 1}, ${lane.which === 'upper' ? 'bè trên' : 'bè dưới'}`}${lane.same ? ' <span style="font-weight:400;color:var(--mute)">· hát giống bè trên</span>' : ''}`;
    div.appendChild(h4);
    if (lane.same) {
      const b = document.createElement('button'); b.className = 'btn small'; b.textContent = 'Tách thành bè riêng';
      b.addEventListener('click', () => { const st = m.raw.staves[lane.k]; st.lower = JSON.parse(JSON.stringify(st.upper)); commit(); });
      div.appendChild(b);
    } else {
      const chips = document.createElement('div'); chips.className = 'chips';
      const evs = m.raw.staves[lane.k][lane.which] || [];
      const pitched = info[lane.k]?.[lane.which] || [];
      evs.forEach((e, idx) => {
        const b = document.createElement('button'); b.type = 'button';
        const isSel = ed.sel && ed.sel.k === lane.k && ed.sel.which === lane.which && ed.sel.idx === idx;
        b.className = 'chip' + (e.r ? ' rest' : '') + (isSel ? ' sel' : '');
        const pv = pitched[idx];
        const name = e.r ? 'Dấu lặng' : (pv?.notes?.length ? pv.notes.map(n => noteName({ ...n, key: m.staves[Math.min(lane.k, m.staves.length - 1)]?.key || 0 }, 0, true)).join('+') : '?');
        b.innerHTML = `<span>${esc(name)}${e.tie ? ' ⌒' : ''}</span><small>${esc(DNAME[e.d] || e.d)}${e.dot ? ' chấm' : ''}${e.tup ? ' chùm 3' : ''}</small>`;
        b.addEventListener('click', () => { ed.sel = { k: lane.k, which: lane.which, idx }; renderEditor(); if (pv?.notes?.[0]) player.preview(pv.notes[0].midi, lane.parts[0]?.i ?? 0, 0.5); });
        chips.appendChild(b);
      });
      const add = document.createElement('button'); add.type = 'button'; add.className = 'chip rest'; add.innerHTML = '<span>+ Thêm</span><small>cuối ô</small>';
      add.addEventListener('click', () => { evs.push({ r: true, d: '4' }); ed.sel = { k: lane.k, which: lane.which, idx: evs.length - 1 }; commit(); });
      chips.appendChild(add);
      div.appendChild(chips);
      const tot = evs.reduce((a, e) => a + evLen(e), 0);
      const sm = document.createElement('p'); sm.className = 'note'; sm.style.margin = '4px 0 0';
      sm.textContent = `Tổng: ${String(Math.round(tot * 1000) / 1000).replace('.', ',')} phách`;
      div.appendChild(sm);
    }
    body.appendChild(div);
  }
  if (ed.sel) body.appendChild(toolsFor(m));
  const rr = document.createElement('div'); rr.className = 'row'; rr.style.marginTop = '16px';
  rr.innerHTML = '<button class="btn small" id="edReread">Đọc lại cả hệ khuông này</button>'
    + (aiAvailable() ? ' <button class="btn small" id="edRereadAi">Nhờ AI đọc lại</button>' : '');
  rr.querySelector('#edReread').addEventListener('click', () => {
    if (!confirm('Đọc lại hệ khuông này từ ảnh? Những chỗ bạn đã sửa trong hệ khuông này sẽ mất.')) return;
    $('editor').close(); rereadSystem(m.page, m.system);
  });
  rr.querySelector('#edRereadAi')?.addEventListener('click', () => { $('editor').close(); rereadSystem(m.page, m.system, { ai: true }); });
  body.appendChild(rr);
}

function selectedEvent() {
  if (!ed.sel) return null;
  const m = state.score.measures[ed.mi];
  const evs = m?.raw.staves?.[ed.sel.k]?.[ed.sel.which];
  if (!Array.isArray(evs) || !evs[ed.sel.idx]) return null;
  return { m, evs, e: evs[ed.sel.idx] };
}

function newHead(page, base, step, dx = 0) {
  const omr = page.omr;
  const id = Math.max(0, ...omr.heads.map(h => h.id)) + 1;
  const s = omr.staves[base.staff];
  const h = { ...base, id, step, y: s.bottom - step * omr.sp / 2, x: base.x + dx, added: 'user' };
  omr.heads.push(h);
  return h;
}

function headUses(page, id) {
  let n = 0;
  for (const sys of page.read || []) for (const m of sys?.measures || []) for (const st of m.staves || []) for (const w of ['upper', 'lower'])
    if (Array.isArray(st[w])) for (const e of st[w]) if ((e.n || []).includes(id)) n++;
  return n;
}

function toolsFor(m) {
  const sel = selectedEvent();
  const wrap = document.createElement('div'); wrap.className = 'tools';
  if (!sel) return wrap;
  const { e, evs } = sel;
  const page = state.song.pages[m.page];
  const staffIdx = page.omr.systems[m.system][ed.sel.k];
  const btn = (label, fn, title) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn small'; b.textContent = label; if (title) b.title = title; b.addEventListener('click', fn); wrap.appendChild(b); return b; };
  if (!e.r) {
    const move = (d) => {
      const id = e.n[e.n.length - 1];
      let h = page.omr.heads.find(x => x.id === id);
      if (!h) return;
      if (headUses(page, id) > 1) { // shared with another part: give this part its own head
        const nh = newHead(page, h, h.step);
        e.n = e.n.map(x => x === id ? nh.id : x);
        if (e.acc && e.acc[id] !== undefined) { e.acc[nh.id] = e.acc[id]; delete e.acc[id]; }
        h = nh;
      }
      h.step += d;
      h.y = page.omr.staves[h.staff].bottom - h.step * page.omr.sp / 2;
      commit(true);
    };
    btn('▲ Cao hơn', () => move(1));
    btn('▼ Thấp hơn', () => move(-1));
    const acc = document.createElement('select'); acc.setAttribute('aria-label', 'Dấu hóa');
    const id = e.n[e.n.length - 1];
    const cur = e.acc?.[id] ?? '';
    for (const [v, l] of [['', 'Theo hóa biểu'], ['#', 'Thăng ♯'], ['b', 'Giáng ♭'], ['n', 'Bình ♮']]) { const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === cur) o.selected = true; acc.appendChild(o); }
    acc.addEventListener('change', () => { e.acc ||= {}; if (acc.value) e.acc[id] = acc.value; else delete e.acc[id]; if (!Object.keys(e.acc).length) delete e.acc; commit(true); });
    wrap.appendChild(acc);
  }
  const dur = document.createElement('select'); dur.setAttribute('aria-label', 'Trường độ');
  for (const v of ['1', '2', '4', '8', '16', '32']) { const o = document.createElement('option'); o.value = v; o.textContent = 'Nốt ' + DNAME[v]; if (String(e.d) === v) o.selected = true; dur.appendChild(o); }
  dur.addEventListener('change', () => { e.d = dur.value; commit(); });
  wrap.appendChild(dur);
  const chk = (label, val, fn) => { const l = document.createElement('label'); const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!val; c.addEventListener('change', () => fn(c.checked)); l.append(c, document.createTextNode(label)); wrap.appendChild(l); };
  chk('Chấm dôi', e.dot, (v) => { if (v) e.dot = 1; else delete e.dot; commit(); });
  if (!e.r) chk('Nối sang nốt sau', e.tie, (v) => { if (v) e.tie = true; else delete e.tie; commit(); });
  if (e.r) {
    btn('Đổi thành nốt', () => {
      const prev = [...evs.slice(0, ed.sel.idx)].reverse().find(x => x.n?.length) || evs.find(x => x.n?.length);
      const ph = prev && page.omr.heads.find(h => h.id === prev.n[0]);
      const base = ph || { staff: staffIdx, x: (m.geo.x0 + m.geo.x1) / 2, kind: 'filled', stem: 'none', dot: false, system: m.system };
      const h = newHead(page, base, ph ? ph.step : 4, ph ? page.omr.sp * 1.5 : 0);
      delete e.r; e.n = [h.id];
      commit(true);
    });
  } else btn('Đổi thành dấu lặng', () => { delete e.n; delete e.acc; delete e.tie; e.r = true; commit(); });
  btn('Thêm nốt phía sau', () => {
    const copy = JSON.parse(JSON.stringify(e));
    if (!e.r) {
      const h = page.omr.heads.find(x => x.id === e.n[0]);
      if (h) { const nh = newHead(page, h, h.step, page.omr.sp * 1.5); copy.n = [nh.id]; delete copy.acc; }
    }
    delete copy.tie;
    evs.splice(ed.sel.idx + 1, 0, copy);
    ed.sel.idx++;
    commit(true);
  });
  btn('Xóa', () => { evs.splice(ed.sel.idx, 1); ed.sel = null; commit(true); });
  return wrap;
}

function commit(redraw) {
  rebuild();
  renderSheet();
  renderEditor();
  saveLocal();
  void redraw;
}

$('edClose').addEventListener('click', () => $('editor').close());
$('edPlay').addEventListener('click', () => {
  const occ = state.score.timeline.find(o => o.m === ed.mi);
  if (occ) { player.playRange(occ.start, occ.start + occ.len); setPlayIcon(true); }
});

// ---------------- shared library (website only) ----------------
// ---- app shell: views, tabs, page transitions
const TABS = { book: 'Tuyển tập', community: 'Cộng đồng', mine: 'Của tôi' };
const ui = { tab: 'book', scroll: {}, swipeBack: false };
try { ui.tab = TABS[sessionStorage.getItem('tapbe:tab')] ? sessionStorage.getItem('tapbe:tab') : 'book'; } catch (e) { /* private mode */ }

function setView(v) {
  const was = document.body.dataset.view;
  if (was === 'library' && v !== 'library') ui.scroll[ui.tab] = scrollY;
  document.body.dataset.view = v;
  $('library').hidden = v !== 'library';
  $('tabbar').hidden = v !== 'library';
  if (was !== v) scrollTo(0, v === 'library' ? ui.scroll[ui.tab] || 0 : 0);
}

function setTab(t) {
  if (!TABS[t]) t = 'book';
  const inLib = document.body.dataset.view === 'library';
  if (inLib && t === ui.tab) { scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); return; }
  if (inLib) ui.scroll[ui.tab] = scrollY;
  ui.tab = t;
  try { sessionStorage.setItem('tapbe:tab', t); } catch (e) { /* private mode */ }
  document.body.dataset.tab = t;
  for (const b of document.querySelectorAll('#tabbar [data-tab]')) {
    const on = b.dataset.tab === t;
    b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
  }
  for (const k of Object.keys(TABS)) $('tab-' + k).hidden = k !== t;
  $('libTitle').textContent = TABS[t]; $('navTitle').textContent = TABS[t];
  $('libSearch').placeholder = t === 'community' ? 'Tìm bài mọi người đã đăng' : 'Tìm tên bài, câu hát, tác giả';
  if (inLib) scrollTo(0, ui.scroll[t] || 0);
  updateCross();
}

// a search runs in both lists; this points at the other one when it has matches
function updateCross() {
  const h = $('crossHint');
  const q = $('libSearch').value.trim();
  let n = 0, to = null;
  if (q && ui.tab === 'book' && state.cloud.library && lib.count) { n = lib.count; to = 'community'; }
  else if (q && ui.tab === 'community' && bk.count) { n = bk.count; to = 'book'; }
  h.hidden = !n;
  if (n) { h.textContent = `${n}${to === 'community' && lib.more ? '+' : ''} bài khớp trong ${TABS[to]}`; h.dataset.to = to; }
}

// slides the new screen in like an app; the swap itself is synchronous, loading goes on after
function navigate(dir, swap) {
  if (!document.startViewTransition || reduced()) { swap(); return Promise.resolve(); }
  document.documentElement.dataset.dir = dir;
  let t;
  try { t = document.startViewTransition(swap); } catch (e) { delete document.documentElement.dataset.dir; swap(); return Promise.resolve(); }
  t.finished.finally(() => { delete document.documentElement.dataset.dir; });
  return t.updateCallbackDone.catch(() => {});
}
function swapTo(url, hint = {}) {
  const toLib = !new URL(url, location.href).search;
  return () => {
    player.stop(); setPlayIcon(false);
    if (toLib) { setView('library'); return; }
    setView('practice');
    $('sheet').innerHTML = '<div class="empty">Đang mở bài…</div>';
    $('songTitle').value = hint.title || '';
    $('cloudBar').hidden = true;
  };
}

function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

function hasReading() { return !!state.song?.pages?.some(p => (p.read || []).some(Boolean)); }

function updateCloudBar() {
  const lib = state.cloud.library, r = state.remote, k = state.key;
  const pub = lib && ((k === 'local' && hasReading()) || ((k === 'cloud' || k === 'kho') && r && !r.mine && r.dirty));
  $('pubBtn').hidden = !pub;
  const edited = k === 'cloud' || k === 'kho';
  $('pubBtn').innerHTML = `<span class="lg">${edited ? 'Đăng bản đã sửa' : 'Đăng lên thư viện'}</span><span class="sm">Đăng</span>`;
  $('pubBtn').setAttribute('aria-label', edited ? 'Đăng bản đã sửa lên thư viện' : 'Đăng lên thư viện');
  $('saveBtn').hidden = !(k === 'cloud' && r?.mine && r.dirty);
  $('shareBtn').hidden = IN_CLAUDE || !(k === 'cloud' || k === 'kho' || SAMPLES[k]);
  $('cloudBar').hidden = $('pubBtn').hidden && $('saveBtn').hidden && $('shareBtn').hidden;
  $('delBtn').hidden = !(k === 'cloud' && r?.mine);
  document.title = state.song?.title ? `${state.song.title} · Tập bè` : 'Tập bè';
}

function go(url, hint = {}) {
  if (state.remote?.dirty && !confirm('Bài này có thay đổi chưa lưu. Vẫn rời đi?')) return;
  const toLib = !new URL(url, location.href).search;
  history.pushState({ fromLib: document.body.dataset.view === 'library' && !toLib }, '', url);
  navigate(toLib ? 'back' : 'forward', swapTo(url, hint)).then(route);
}
// back to the library: a real step back when we came from it, so the list keeps its place
function goBack() {
  if (history.state?.fromLib) {
    if (state.remote?.dirty && !confirm('Bài này có thay đổi chưa lưu. Vẫn rời đi?')) return;
    ui.swipeBack = true;
    history.back();
  } else go(location.pathname);
}
function onPop() {
  if (!ui.swipeBack) { route(); return; }
  ui.swipeBack = false;
  navigate('back', swapTo(location.href)).then(route);
}

async function route() {
  const q = new URLSearchParams(location.search);
  try {
    if (q.get('song')) await openCloud(q.get('song'));
    else if (q.get('bai')) await openKho(q.get('bai'));
    else if (SAMPLES[q.get('sample')]) await loadSample(q.get('sample'));
    else if (q.has('draft') && loadLocal()?.pages?.length) setSong(loadLocal(), 'local');
    else await showLibrary();
  } catch (e) {
    console.error(e);
    setView('practice');
    $('sheet').innerHTML = '';
    showError(e?.message || String(e));
  }
}

async function openCloud(id) {
  if (!state.cloud.library) throw new Error('Thư viện chưa được nối với Supabase nên chưa mở được bài này.');
  player.stop(); setPlayIcon(false);
  setView('practice');
  $('sheet').innerHTML = '<div class="empty">Đang mở bài…</div>';
  const [row, me] = await Promise.all([cloud.getSong(id), cloud.myId()]);
  const song = row.data;
  if (!song?.pages?.length || !song.pages.every(p => okSrc(p.src) && p.omr)) throw new Error('Bài này bị hỏng dữ liệu.');
  song.title = row.title;
  song.pages.forEach(p => { p.ignored ||= []; p.read ||= []; });
  song.parts ||= [];
  state.canvases = [];
  setSong(song, 'cloud', { remote: { id: row.id, mine: !!me && row.owner === me, dirty: false } });
}

// pictures may only come from https (the Supabase bucket), the bundled samples, or a local test server
const okSrc = (u) => /^(https:\/\/|http:\/\/localhost[:/]|samples\/)/.test(u || '');
const lib = { q: '', last: null, seq: 0 };
function card({ href, title, thumb, parts, sub }) {
  const a = document.createElement('a');
  a.className = 'card'; a.href = href;
  a.innerHTML = `<div class="thumb">${thumb ? `<img loading="lazy" alt="" src="${esc(thumb)}">` : ''}</div><div class="meta"><h4>${esc(title)}</h4><p>${esc(sub)}</p><div class="dots">${(parts || []).map(p => `<span>${esc(p)}</span>`).join('')}</div></div>`;
  a.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(href, { title }); });
  return a;
}
async function showLibrary() {
  player.stop(); setPlayIcon(false);
  state.song = null; state.score = null; state.key = null; state.remote = null;
  setView('library');
  document.title = 'Tập bè · Thư viện';
  const sc = $('sampleCards');
  sc.textContent = '';
  const draft = loadLocal();
  if (draft?.pages?.length) sc.appendChild(card({ href: '?draft=1', title: draft.title || 'Bản nháp', thumb: draft.pages[0].src, parts: (draft.parts || []).map(p => p.name), sub: 'Bản đang làm trên máy này, chưa đăng' }));
  for (const [k, m] of Object.entries(SAMPLES)) sc.appendChild(card({ href: `?sample=${k}`, title: m.title, thumb: `samples/${k}.png`, parts: m.parts, sub: `Bài mẫu · ${m.parts.length} bè` }));
  showBook();
  if (!state.cloud.library) {
    $('libCards').innerHTML = '<p class="note">Thư viện chung chưa được nối với Supabase. Bạn vẫn tải bản nhạc lên và tập được trên máy này.</p>';
    $('libMore').hidden = true;
    return;
  }
  if (!lib.at || Date.now() - lib.at > 120000) await loadLib(true);
}
async function loadLib(reset) {
  const box = $('libCards');
  if (!reset && lib.busy) return;
  const my = ++lib.seq;
  lib.busy = true;
  if (reset) { lib.last = null; lib.count = 0; if (!box.querySelector('.card')) box.innerHTML = '<p class="note">Đang tải…</p>'; }
  let rows;
  try { rows = await cloud.listSongs({ q: lib.q, before: lib.last }); }
  catch (e) { if (my === lib.seq) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; lib.busy = false; } return; }
  if (my !== lib.seq) return;
  lib.busy = false; lib.at = Date.now();
  if (reset) box.textContent = '';
  lib.count = (lib.count || 0) + rows.length; lib.more = rows.length >= 24;
  for (const r of rows) {
    const date = new Date(r.created_at).toLocaleDateString('vi-VN');
    box.appendChild(card({ href: `?song=${r.id}`, title: r.title, thumb: okSrc(r.thumb) ? r.thumb : null, parts: r.parts, sub: [`${r.parts?.length || 0} bè`, r.author, date].filter(Boolean).join(' · ') }));
  }
  lib.last = rows.length ? rows[rows.length - 1].created_at : lib.last;
  $('libMore').hidden = rows.length < 24;
  if (reset && !rows.length) box.innerHTML = `<p class="note">${lib.q ? 'Không có bài nào khớp.' : 'Chưa có bài nào. Hãy tải bản nhạc lên và đăng bài đầu tiên!'}</p>`;
  updateCross();
}

// ---- song book: searched on this device
const bk = { book: null, sec: null, n: 0, lyrics: false };
async function showBook() {
  const box = $('bookBox');
  try { bk.book = await kho.loadBook('ls'); } catch (e) { box.hidden = true; return; }
  box.hidden = false;
  $('bookTitle').textContent = bk.book.name;
  if (bk.shown === `${$('libSearch').value.trim()}|${bk.sec}`) return; // still on screen as it was
  const chips = $('bookChips');
  if (!chips.childElementCount) {
    ['Tất cả', ...bk.book.sections].forEach((name, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'bchip'; b.textContent = name;
      b.setAttribute('aria-pressed', String(i === 0));
      b.addEventListener('click', () => {
        bk.sec = i === 0 ? null : i - 1;
        chips.querySelectorAll('.bchip').forEach((c, k) => c.setAttribute('aria-pressed', String(k === i)));
        renderBook(true);
      });
      chips.appendChild(b);
    });
  }
  renderBook(true);
}
function lyricLine(s, q) {
  const fq = kho.fold(q);
  if (!fq || !s.lyr || s.ft.includes(fq) || (s.ff && s.ff.includes(fq))) return null;
  const words = fq.split(' ');
  const lines = s.lyr.split(' / ');
  const hit = lines.find(l => kho.fold(l).includes(fq)) || lines.find(l => words.every(w => kho.fold(l).includes(w)));
  return hit ? hit.replace(/^(\d+\.|đk:)\s*/i, '') : null;
}
function renderBook(reset) {
  if (!bk.book) return;
  const q = $('libSearch').value.trim();
  if (q && !bk.lyrics) {
    bk.lyrics = true;
    kho.loadLyrics(bk.book).then((ok) => { if (ok && $('libSearch').value.trim()) renderBook(true); });
  }
  const list = kho.search(bk.book, q, { section: bk.sec });
  if (reset) { bk.n = 0; bk.shown = `${q}|${bk.sec}`; }
  bk.count = list.length;
  const box = $('bookList');
  if (reset) box.textContent = '';
  const upto = Math.min(list.length, bk.n + 40);
  for (let k = bk.n; k < upto; k++) {
    const s = list[k];
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `?bai=${bk.book.key}-${s.i}`;
    const line = lyricLine(s, q);
    a.innerHTML = `<span class="st"><b>${esc(s.t)}</b><span class="pg">tr. ${s.n}</span></span>`
      + `<span class="sm2">${esc([s.a, bk.sec === null ? s.sec : ''].filter(Boolean).join(' · '))}</span>`
      + (line ? `<span class="fl">“${esc(line)}”</span>` : s.f ? `<span class="fl">${esc(s.f)}…</span>` : '');
    a.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(a.getAttribute('href'), { title: s.t }); });
    li.appendChild(a);
    box.appendChild(li);
  }
  bk.n = upto;
  const total = bk.sec === null ? bk.book.songs.length : bk.book.songs.filter(s => s.c === bk.sec).length;
  $('bookCount').textContent = q ? `${list.length} bài khớp` : `${total} bài`;
  $('bookMore').hidden = upto >= list.length;
  if (!list.length) box.innerHTML = `<li class="note">Không có bài nào khớp “${esc(q)}”${bk.sec !== null ? ' trong chủ đề này' : ''}.</li>`;
  updateCross();
}

function openPublish() {
  const s = state.song;
  if (!s) return;
  const unread = s.pages.reduce((a, p) => a + p.omr.systems.filter((_, i) => !p.read?.[i]).length, 0);
  const bad = state.score.measures.filter(m => m.problems.length).length;
  $('pubName').value = s.title || '';
  try { $('pubAuthor').value = localStorage.getItem('tapbe:author') || ''; } catch (e) { /* ignore */ }
  const warn = [unread ? `${unread} hệ khuông chưa đọc được` : '', bad ? `${bad} ô nhịp cần kiểm tra` : ''].filter(Boolean).join(', ');
  $('pubWarn').textContent = warn ? `Lưu ý: còn ${warn}. Bạn vẫn đăng được, rồi sửa và bấm Lưu thay đổi sau.` : '';
  $('pubWarn').hidden = !warn;
  $('pubErr').hidden = true; $('pubStatus').textContent = '';
  $('pubDlg').showModal();
}
async function doPublish() {
  const title = $('pubName').value.trim();
  const author = $('pubAuthor').value.trim();
  if (!title) return;
  try { localStorage.setItem('tapbe:author', author); } catch (e) { /* ignore */ }
  const go_ = $('pubGo');
  go_.disabled = true; go_.textContent = 'Đang đăng…'; $('pubErr').hidden = true;
  try {
    const { id, song } = await cloud.publishSong(state.song, { title, author, onStatus: (m) => { $('pubStatus').textContent = m; } });
    state.song.title = title;
    state.song.pages.forEach((p, i) => { p.src = song.pages[i].src; });
    $('songTitle').value = title;
    if (state.key === 'local') { try { localStorage.removeItem('tapbe:song'); } catch (e) { /* ignore */ } }
    state.key = 'cloud';
    state.remote = { id, mine: true, dirty: false };
    history.replaceState(history.state, '', `?song=${id}`);
    lib.at = 0;
    $('pubDlg').close();
    updateCloudBar();
    const copied = await copyText(location.href);
    toast(copied ? 'Đã đăng! Đường dẫn bài đã được chép, gửi cho mọi người nhé.' : 'Đã đăng bài lên thư viện.', 5000);
  } catch (e) {
    console.error(e);
    $('pubErr').textContent = e?.message || String(e); $('pubErr').hidden = false;
  } finally {
    go_.disabled = false; go_.textContent = 'Đăng bài'; $('pubStatus').textContent = '';
  }
}
async function saveCloud() {
  const b = $('saveBtn');
  b.disabled = true; b.textContent = 'Đang lưu…';
  lib.at = 0;
  try {
    const saved = await cloud.updateSong(state.remote.id, state.song, { title: state.song.title || 'Bài hát' });
    state.song.pages.forEach((p, i) => { p.src = saved.pages[i].src; });
    state.remote.dirty = false;
    toast('Đã lưu thay đổi.');
  } catch (e) {
    console.error(e);
    toast(e?.message || String(e), 6000);
    if (e?.code === 'not_owner') state.remote.mine = false;
  } finally {
    b.disabled = false; b.innerHTML = '<span class="lg">Lưu thay đổi</span><span class="sm">Lưu</span>';
    updateCloudBar();
  }
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) { return false; }
}
async function shareSong() {
  const url = location.origin + location.pathname + (state.key === 'cloud' ? `?song=${state.remote.id}` : state.key === 'kho' ? `?bai=${state.remote.kho}` : `?sample=${state.key}`);
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: state.song?.title || 'Tập bè', url }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  if (await copyText(url)) toast('Đã chép đường dẫn bài hát.');
  else prompt('Chép đường dẫn này để gửi:', url);
}
async function deleteCloud() {
  if (!state.remote?.mine) return;
  if (!confirm(`Xoá bài "${state.song.title}" khỏi thư viện? Không khôi phục được.`)) return;
  try {
    await cloud.deleteSong(state.remote.id, state.song);
    state.remote = null;
    lib.at = 0;
    toast('Đã xoá bài.');
    history.pushState(null, '', location.pathname);
    route();
  } catch (e) { toast(e?.message || String(e), 6000); }
}

// ---------------- wiring ----------------
$('libBtn').addEventListener('click', goBack);
$('brand').addEventListener('click', (e) => { e.preventDefault(); if (!IN_CLAUDE) go(location.pathname); });
$('pubBtn').addEventListener('click', openPublish);
$('pubDlg').querySelector('form').addEventListener('submit', (e) => { if (e.submitter?.value === 'ok') { e.preventDefault(); doPublish(); } });
$('saveBtn').addEventListener('click', saveCloud);
$('shareBtn').addEventListener('click', shareSong);
$('delBtn').addEventListener('click', deleteCloud);
$('libMore').addEventListener('click', () => loadLib(false));
$('libSearch').addEventListener('input', (e) => {
  renderBook(true);
  if (!state.cloud.library) return;
  clearTimeout(lib.timer); lib.timer = setTimeout(() => { lib.q = e.target.value; loadLib(true); }, 300);
});
$('libSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('crossHint').addEventListener('click', (e) => setTab(e.currentTarget.dataset.to));
for (const b of document.querySelectorAll('#tabbar [data-tab]')) b.addEventListener('click', () => { if (b.dataset.tab !== ui.tab) buzz(); setTab(b.dataset.tab); });
$('tabbar').addEventListener('keydown', (e) => {
  const keys = Object.keys(TABS), i = keys.indexOf(ui.tab);
  const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
  if (j === null) return;
  const t = keys[(j + keys.length) % keys.length];
  setTab(t); $('tb-' + t).focus();
});
document.querySelectorAll('[data-upload]').forEach(b => b.addEventListener('click', () => $('file').click()));
{
  // lists load more by themselves as you near their end
  const more = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting && !e.target.hidden) e.target.click(); }, { rootMargin: '0px 0px 700px 0px' });
  more.observe($('bookMore')); more.observe($('libMore'));
  // the large title folds into the bar once it scrolls away
  const fold = new IntersectionObserver(([e]) => document.body.classList.toggle('collapsed', !e.isIntersecting && document.body.dataset.view === 'library'), { rootMargin: '-56px 0px 0px 0px' });
  fold.observe($('libTitle'));
}
$('bookMore').addEventListener('click', () => renderBook(false));
addEventListener('beforeunload', (e) => { if (state.remote?.dirty) { e.preventDefault(); e.returnValue = ''; } });
$('playBtn').addEventListener('click', togglePlay);
{
  // dragging the bar shows where it will land; playback moves there on release
  const seek = $('seek');
  const at = () => (state.score?.total || 0) * seek.value / 1000;
  seek.addEventListener('input', () => {
    if (!state.score) return;
    if (!player.playing) { player.seek(at()); return; }
    state.seeking = true;
    const sc = state.score, occ = findOcc(at());
    $('posN').textContent = `${occ.m + 1}/${sc.measures.length}`;
  });
  seek.addEventListener('change', () => { if (!state.score) return; state.seeking = false; player.seek(at()); });
  $('mixBtn').addEventListener('click', () => $('partsPanel').scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }));
  // room kept free under the page for the floating player and tab bar
  const foot = document.querySelector('footer'), tabs = $('tabbar'), root = document.documentElement.style;
  const ro = new ResizeObserver(() => {
    if (foot.offsetHeight) root.setProperty('--fh', foot.offsetHeight + 'px');
    if (tabs.offsetHeight) root.setProperty('--tbh', tabs.offsetHeight + 'px');
  });
  ro.observe(foot); ro.observe(tabs);
}
document.addEventListener('input', (e) => { if (e.target.type === 'range') fillRange(e.target); }, true);
$('stopBtn').addEventListener('click', () => { player.stop(); setPlayIcon(false); });
$('slower').addEventListener('click', () => { setTempo(player.bpm - 4); snapshot(); });
$('faster').addEventListener('click', () => { setTempo(player.bpm + 4); snapshot(); });
$('tempo').addEventListener('input', (e) => { setTempo(+e.target.value); snapshot(); });
$('trDown').addEventListener('click', () => { setTranspose(state.transpose - 1); snapshot(); });
$('trUp').addEventListener('click', () => { setTranspose(state.transpose + 1); snapshot(); });
$('timbre').addEventListener('change', (e) => { player.timbre = e.target.value; practiceSum(); snapshot(); });
$('metro').addEventListener('change', (e) => { player.metronome = e.target.checked; snapshot(); });
$('repeats').addEventListener('change', () => { player.stop(); setPlayIcon(false); clearLoop(); rebuild(); renderSheet(); snapshot(); });
$('others').addEventListener('input', (e) => { state.mix.others = e.target.value / 100; $('othersV').textContent = e.target.value + '%'; applyLevels(); snapshot(); });
$('minus').addEventListener('change', (e) => { state.mix.minus = e.target.checked; applyLevels(); snapshot(); });
$('labelsBtn').addEventListener('click', () => setLabels(!state.labels));
$('editBtn').addEventListener('click', () => {
  state.edit = !state.edit;
  $('editBtn').setAttribute('aria-pressed', state.edit); $('editBtn').classList.toggle('on', state.edit);
  if (state.edit) { setLabels(true); if (state.loopPick !== null) clearLoop(); }
});
$('loopBtn').addEventListener('click', () => {
  if (player.loop || state.loopPick !== null) { clearLoop(); return; }
  if (state.edit) $('editBtn').click();
  state.loopPick = -1;
  buzz();
  $('loopBtn').setAttribute('aria-pressed', 'true'); $('loopBtn').classList.add('on');
  $('loopNote').textContent = 'Bấm ô nhịp bắt đầu';
});
$('songTitle').addEventListener('change', (e) => { if (state.song) { state.song.title = e.target.value; saveLocal(); } });
$('songTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('songTitle').addEventListener('blur', (e) => { e.target.scrollLeft = 0; });
document.querySelectorAll('[data-sample]').forEach(b => b.addEventListener('click', () => loadSample(b.dataset.sample).catch(err => showError(err.message))));
$('file').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; handleFiles(f); });
$('pstop').addEventListener('click', () => { state.abort?.abort(); hideProgress(); });
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', (e) => { if (e.target === document.documentElement || e.target === document.body) document.body.classList.remove('drop'); });
addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('drop'); handleFiles([...(e.dataTransfer?.files || [])]); });
// bottom sheets: drag the top down to close them
function sheetDrag(dlg) {
  let y0 = null, t0 = 0, dy = 0;
  dlg.addEventListener('pointerdown', (e) => {
    if (!matchMedia('(max-width: 600px)').matches || e.button) return;
    if (e.clientY - dlg.getBoundingClientRect().top > 64 || e.target.closest('button,input,select,a,label')) return;
    y0 = e.clientY; t0 = e.timeStamp; dy = 0;
    dlg.setPointerCapture(e.pointerId);
    dlg.style.transition = 'none';
  });
  dlg.addEventListener('pointermove', (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); dlg.style.transform = `translateY(${dy}px)`; });
  const end = (e) => {
    if (y0 === null) return;
    y0 = null;
    const fast = dy / Math.max(1, e.timeStamp - t0) > 0.5;
    dlg.style.transition = 'transform .28s cubic-bezier(.32,.72,0,1)';
    if (dy > 120 || (fast && dy > 30)) {
      dlg.style.transform = 'translateY(100%)';
      setTimeout(() => { dlg.close('cancel'); dlg.style.transform = ''; dlg.style.transition = ''; }, 260);
    } else dlg.style.transform = '';
  };
  dlg.addEventListener('pointerup', end); dlg.addEventListener('pointercancel', end);
}
sheetDrag($('pubDlg')); sheetDrag($('editor'));
// :active styles on iOS need a touch listener
addEventListener('touchstart', () => {}, { passive: true });
// installed on a phone there is no browser back gesture: swipe from the left edge instead
if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
  let sx = null, sy = 0;
  addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = !IN_CLAUDE && document.body.dataset.view === 'practice' && t.clientX < 24 ? t.clientX : null; sy = t.clientY; }, { passive: true });
  addEventListener('touchend', (e) => { if (sx === null) return; const t = e.changedTouches[0]; if (t.clientX - sx > 80 && Math.abs(t.clientY - sy) < 70) goBack(); sx = null; }, { passive: true });
}
addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || $('editor').open) return;
  if (/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement?.tagName || '')) return;
  e.preventDefault(); togglePlay();
});

function snapshot() {
  const h = window.claude?.hot;
  if (!h) return;
  h.snapshot(() => ({ key: state.key, bpm: player.bpm, tr: state.transpose, timbre: player.timbre, metro: player.metronome, focus: state.mix.focus, others: state.mix.others, minus: state.mix.minus, repeats: $('repeats').checked }));
}

async function start(d = {}) {
  if (!IN_CLAUDE) {
    document.body.classList.add('web');
    document.querySelector('.samples').hidden = true;
    $('libBtn').hidden = false;
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    setTab(ui.tab);
    practiceSum();
    state.cloud = await cloudP;
    addEventListener('popstate', onPop);
    await route();
    return;
  }
  try {
    if (d.timbre) { player.timbre = d.timbre; $('timbre').value = d.timbre; }
    practiceSum();
    if (d.metro) { player.metronome = true; $('metro').checked = true; }
    if (d.repeats === false) $('repeats').checked = false;
    if (Number.isFinite(d.others)) state.mix.others = d.others;
    const local = loadLocal();
    if ((d.key === 'local' || !d.key) && local && local.pages?.length) setSong(local, 'local');
    else await loadSample(d.key && d.key !== 'local' ? d.key : 'maranatha');
    if (Number.isFinite(d.bpm)) setTempo(d.bpm);
    if (Number.isFinite(d.tr) && d.tr) setTranspose(d.tr);
    if (d.focus !== undefined && d.focus !== null && d.focus < state.song.parts.length) { state.mix.focus = d.focus; state.mix.minus = !!d.minus; renderParts(); applyLevels(); }
  } catch (e) {
    console.error(e);
    $('sheet').innerHTML = '';
    showError('Không mở được bài: ' + (e?.message || e));
  }
}
window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {});
window.__tapbe = { state, player, handleFiles, loadSample, rereadSystem };
}
