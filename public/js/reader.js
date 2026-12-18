// Reads rhythm, parts and repeats of one system with Claude.
// The noteheads (and so the pitches) come from omr.js; Claude refers to them by id.

import { evLen, timeLen } from './score.js';

const LETTERS = 'CDEFGAB';

export function systemBox(omr, sysIdx) {
  const st = omr.systems[sysIdx].map(i => omr.staves[i]);
  const sp = omr.sp;
  const top = st[0].top, bottom = st[st.length - 1].bottom;
  const prev = sysIdx > 0 ? omr.staves[omr.systems[sysIdx - 1].slice(-1)[0]].bottom : null;
  const next = sysIdx < omr.systems.length - 1 ? omr.staves[omr.systems[sysIdx + 1][0]].top : null;
  let y0 = prev !== null ? Math.max(prev + 4 * sp, (prev + top) / 2 - 2 * sp) : top - 6 * sp;
  let y1 = next !== null ? Math.min(next - 4 * sp, (bottom + next) / 2 + 2 * sp) : bottom + 7 * sp;
  y0 = Math.max(0, Math.min(y0, top - 3.5 * sp));
  y1 = Math.min(omr.H, Math.max(y1, bottom + 3 * sp));
  const x0 = Math.max(0, Math.min(...st.map(s => s.x0)) - 2 * sp);
  const x1 = Math.min(omr.W, Math.max(...st.map(s => s.x1)) + 2 * sp);
  return { x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1) };
}

function crop(canvas, b) {
  const c = document.createElement('canvas');
  c.width = b.x1 - b.x0; c.height = b.y1 - b.y0;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(canvas, b.x0, b.y0, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

function annotate(clean, heads, b, sp) {
  const c = document.createElement('canvas');
  c.width = clean.width; c.height = clean.height;
  const x = c.getContext('2d');
  x.drawImage(clean, 0, 0);
  x.lineWidth = Math.max(1.5, sp * 0.12);
  x.font = `bold ${Math.round(sp * 0.85)}px sans-serif`;
  x.textBaseline = 'middle';
  for (const h of heads) {
    const cx = h.x - b.x0, cy = h.y - b.y0;
    x.strokeStyle = 'rgba(220,0,40,0.9)';
    x.beginPath(); x.ellipse(cx, cy, sp * 0.75, sp * 0.6, 0, 0, Math.PI * 2); x.stroke();
    const label = String(h.id);
    const tx = cx + sp * 0.8, ty = cy - sp * 0.55;
    const w = x.measureText(label).width;
    x.fillStyle = 'rgba(255,255,255,0.85)';
    x.fillRect(tx - 1, ty - sp * 0.45, w + 2, sp * 0.9);
    x.fillStyle = '#d0002a';
    x.fillText(label, tx, ty);
  }
  return c;
}

const blobOf = (c, type = 'image/png') => new Promise(r => c.toBlob(r, type));

function treblePos(step) {
  const dia = 30 + step;
  return LETTERS[((dia % 7) + 7) % 7] + Math.floor(dia / 7);
}

export function buildPrompt(omr, sysIdx, ctx) {
  const b = systemBox(omr, sysIdx);
  const staffIds = omr.systems[sysIdx];
  const heads = omr.heads.filter(h => staffIds.includes(h.staff));
  const bars = omr.barlines.filter(bl => bl.system === sysIdx);
  const lines = [];
  staffIds.forEach((si, k) => {
    lines.push(`Staff ${k + 1} (${k === 0 ? 'top' : k === staffIds.length - 1 ? 'bottom' : 'middle'}):`);
    for (const h of heads.filter(h => h.staff === si)) {
      lines.push(`  id ${h.id}: x=${Math.round(h.x - b.x0)}, ${treblePos(h.step)}, ${h.kind === 'hollow' ? 'open (white) head' : 'black head'}, stem ${h.stem}${h.dot ? ', small dot found right of it (check whether it is a duration dot)' : ''}`);
    }
  });
  const barTxt = bars.map(bl => {
    const tags = [];
    if (bl.systemStart) tags.push('system start line');
    if (bl.kind !== 'single') tags.push(bl.kind === 'double' ? 'double bar' : 'thick+thin bar');
    if (bl.repeatStart) tags.push('repeat dots on its right');
    if (bl.repeatEnd) tags.push('repeat dots on its left');
    return `x=${bl.x - b.x0}${tags.length ? ' (' + tags.join(', ') + ')' : ''}`;
  }).join('; ') || 'none found';

  const context = ctx ? `Context from the previous system: clefs ${ctx.staves.map(s => s.clef).join(', ')}; key ${ctx.staves[0]?.key ?? 0}; time ${ctx.time || 'unknown'}.${ctx.openTies ? ' Some notes at the end of the previous system are tied into this one.' : ''}` : 'This is the first system of the song.';

  return `You are reading ONE system (one line) of printed vocal sheet music, so it can be played back part by part for choir practice. Accuracy matters more than speed: check every measure.

A computer vision step has already found every notehead and measured its exact position on the staff. Do NOT re-read pitches: the positions below are exact. Your job is the rest: clef, key signature, time signature, rhythm (durations, dots, rests, ties), which singing part each notehead belongs to, printed accidentals, and barline/repeat structure.

Image 1 is the system as printed. Image 2 is the same system with each detected notehead circled in red and labelled with its id.

${context}

Detected noteheads (x in pixels from the left of the image; the note name assumes a treble clef — only tell me the real clef, never change positions):
${lines.join('\n')}

Detected barlines: ${barTxt}

How to answer:
- Measures: one per space between barlines that holds music, left to right. Skip the space that only holds clef/key/time signature. A short first measure (pickup) is a measure too.
- Each staff has up to two singing parts, "upper" and "lower".
  * Two noteheads on one stem: the higher one is "upper", the lower one is "lower"; same duration.
  * Separate stems (upper part stems up, lower part stems down): follow the stems; their rhythms may differ.
  * One notehead sung by both parts (stems both ways, or one head where both parts clearly sing the same note): put that id in both parts.
  * If in this measure the staff carries a single melody line only, write "lower":"same".
- Use every id. An id that is not really a notehead (part of a clef, a letter, a flag) goes in "notNotes". If you see a notehead with no red circle, add it to "missing" as {"staff":1,"x":123,"pos":"E5"} (pos named as if treble clef, like the list) and use it in the rhythm as {"new":0,"d":"4"} (0 = its index in "missing").
- Event shapes: note {"n":[id],"d":"8"}; rest {"r":true,"d":"4"}. "d": "1" whole, "2" half, "4" quarter, "8" eighth, "16", "32". Add "dot":1 for a dotted note, "tup":[3,2] for a triplet note. Write rests explicitly in every part.
- "tie":true on a note tied to the next note of the same part (same pitch; ties also cross barlines and the end of the system). A curve joining different pitches is a slur: ignore it.
- "acc": accidentals printed just before a notehead, e.g. {"acc":{"12":"#"}} with "#", "b", "n" (natural), "x", "bb". Never list key-signature sharps/flats.
- Per staff: "clef" is "G" (treble), "G8" (treble with a small 8 below: sounds an octave lower), "F" (bass), "C3" (alto) or "C4" (tenor clef); "key" is the number of sharps (positive) or flats (negative) in the key signature, 0 if none. If this system prints none, repeat the context values.
- "time": the time signature printed on this system (e.g. "2/4"), else null.
- Per measure "bars" (omit false values): "repeatStart":true if the measure starts after a repeat sign ‖: ; "repeatEnd":true if it ends with :‖ ; "volta":1 or 2 if it lies under a "1." or "2." ending bracket; "end":"double" or "final" if it ends with a double or thick final barline. "text": "Fine", "D.C.", "D.C. al Fine", "D.S.", "Segno" or "Coda" when printed at that measure.
- Before answering, add up every part of every measure. Each must equal the time signature, except a pickup, a measure at a section end, or one split by a 1./2. ending. If a sum is wrong, look again at flags, beams (one beam = eighths, two = sixteenths), dots and open heads.

Reply with JSON only, no prose:
{"staves":[{"clef":"G","key":0}],"time":"2/4","measures":[{"bars":{"repeatStart":true},"staves":[{"upper":[{"r":true,"d":"8"},{"n":[2],"d":"8"}],"lower":"same"}]}],"notNotes":[],"missing":[]}`;
}

export function parseJSON(text) {
  let t = (text || '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1];
  const a = t.indexOf('{'), z = t.lastIndexOf('}');
  if (a < 0 || z < a) throw new Error('no JSON object');
  return JSON.parse(t.slice(a, z + 1));
}

// Replace {"new":k} events by virtual heads and drop notNotes. Mutates omr (adds heads).
export function absorb(json, omr, sysIdx) {
  const staffIds = omr.systems[sysIdx];
  const map = new Map();
  (json.missing || []).forEach((m, k) => {
    const si = staffIds[Math.max(0, Math.min(staffIds.length - 1, (m.staff || 1) - 1))];
    const s = omr.staves[si];
    const mm = /^([A-G])(\d)$/.exec(String(m.pos || '').toUpperCase());
    if (!mm || !s) return;
    const dia = +mm[2] * 7 + LETTERS.indexOf(mm[1]);
    const step = dia - 30;
    const b = systemBox(omr, sysIdx);
    const id = Math.max(0, ...omr.heads.map(h => h.id)) + 1;
    const h = { id, kind: 'filled', x: (m.x || 0) + b.x0, y: s.bottom - step * omr.sp / 2, staff: si, step, stem: 'none', dot: false, system: sysIdx, added: 'ai' };
    omr.heads.push(h);
    map.set(k, id);
  });
  for (const m of json.measures || []) for (const st of m.staves || []) for (const which of ['upper', 'lower']) {
    if (!Array.isArray(st[which])) continue;
    st[which] = st[which].map(e => {
      if (e && e.new !== undefined) {
        const id = map.get(e.new);
        const { new: _, ...rest } = e;
        return id ? { ...rest, n: [id] } : { ...rest, r: true };
      }
      return e;
    });
  }
  delete json.missing;
  return json;
}

// Problems Claude should fix (in English, sent back to it) — empty if fine.
export function checkSystem(json, omr, sysIdx, ctxTime) {
  const out = [];
  if (!json || !Array.isArray(json.measures) || !json.measures.length) return ['No measures were returned.'];
  const staffIds = omr.systems[sysIdx];
  const ids = new Set(omr.heads.filter(h => staffIds.includes(h.staff)).map(h => h.id));
  const used = new Set();
  const expected = timeLen(json.time || ctxTime);
  json.measures.forEach((m, i) => {
    if (!Array.isArray(m.staves) || m.staves.length !== staffIds.length) out.push(`Measure ${i + 1}: expected ${staffIds.length} staves, got ${m.staves?.length ?? 0}.`);
    (m.staves || []).forEach((st, k) => {
      const totals = {};
      for (const which of ['upper', 'lower']) {
        const l = which === 'lower' && st.lower === 'same' ? st.upper : st[which];
        if (!Array.isArray(l)) { out.push(`Measure ${i + 1}, staff ${k + 1}: "${which}" is missing.`); continue; }
        let t = 0;
        for (const e of l) {
          if (!e || !e.d) { out.push(`Measure ${i + 1}, staff ${k + 1} ${which}: an event has no duration.`); continue; }
          t += evLen(e);
          for (const id of e.n || []) {
            if (!ids.has(id)) out.push(`Measure ${i + 1}, staff ${k + 1}: id ${id} is not on this staff.`);
            used.add(id);
          }
        }
        totals[which] = t;
      }
      if (totals.upper !== undefined && totals.lower !== undefined && Math.abs(totals.upper - totals.lower) > 1e-6)
        out.push(`Measure ${i + 1}, staff ${k + 1}: upper part adds up to ${totals.upper} quarter notes but lower part to ${totals.lower}.`);
      const tot = Math.max(totals.upper || 0, totals.lower || 0);
      const edge = i === 0 || i === json.measures.length - 1 || m.bars?.volta || m.bars?.end || m.bars?.repeatEnd || m.text;
      if (expected && tot > expected + 1e-6) out.push(`Measure ${i + 1}, staff ${k + 1}: adds up to ${tot} quarter notes, more than the ${json.time || ctxTime} measure (${expected}).`);
      else if (expected && tot < expected - 1e-6 && !edge) out.push(`Measure ${i + 1}, staff ${k + 1}: adds up to ${tot} quarter notes, less than the ${json.time || ctxTime} measure (${expected}).`);
    });
  });
  const ignored = new Set((json.notNotes || []).map(Number));
  const unused = [...ids].filter(id => !used.has(id) && !ignored.has(id));
  if (unused.length) out.push(`These ids were not used: ${unused.join(', ')}. Place each in a part, or list it in "notNotes" if it is not a notehead.`);
  return out;
}

export async function readSystem(sample, pageCanvas, omr, sysIdx, ctx, { signal, onStatus } = {}) {
  const b = systemBox(omr, sysIdx);
  const clean = crop(pageCanvas, b);
  const staffIds = omr.systems[sysIdx];
  const heads = omr.heads.filter(h => staffIds.includes(h.staff));
  const ann = annotate(clean, heads, b, omr.sp);
  const images = [await blobOf(clean), await blobOf(ann)];
  const prompt = buildPrompt(omr, sysIdx, ctx);
  const ask = async (input) => {
    const r = await sample(input, { images, modelTier: 'complex', signal, cache: false });
    return r.text;
  };
  onStatus?.('Đang đọc trường độ và bè…');
  let text = await ask(prompt);
  let json, problems;
  try { json = parseJSON(text); problems = checkSystem(json, omr, sysIdx, ctx?.time); }
  catch (e) { json = null; problems = ['The answer was not valid JSON: ' + e.message]; }
  for (let round = 0; round < 2 && problems.length; round++) {
    onStatus?.(`Đang tự kiểm tra lại (${problems.length} chỗ chưa khớp)…`);
    const fix = `I checked your answer and found these problems:\n- ${problems.slice(0, 25).join('\n- ')}\n\nLook at the image again, especially those measures, and reply with the complete corrected JSON only.`;
    let text2;
    try { text2 = await ask([{ role: 'user', content: prompt }, { role: 'assistant', content: text }, { role: 'user', content: fix }]); }
    catch (e) { if (e?.name === 'AbortError' || e?.code === 'rate_limited' || e?.code === 'not_granted') throw e; break; }
    let j2, p2;
    try { j2 = parseJSON(text2); p2 = checkSystem(j2, omr, sysIdx, ctx?.time); }
    catch (e) { continue; }
    if (!json || p2.length <= problems.length) { json = j2; problems = p2; text = text2; }
  }
  if (!json) throw new Error('Không đọc được câu trả lời của AI cho hệ khuông này.');
  const notNotes = (json.notNotes || []).map(Number).filter(Number.isFinite);
  absorb(json, omr, sysIdx);
  delete json.notNotes;
  return { json, problems, notNotes };
}
