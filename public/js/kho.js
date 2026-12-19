// Song books bundled with the site: an index of songs, their lyrics for searching,
// one picture per page of the book, and the notes of each song read ahead of time
// from the book's PDF.

const BOOKS = { ls: 'kho/laudato-si/' };
const cache = new Map();

// lower case, no Vietnamese marks, only letters and digits, so "Ben bo" finds "Bến bờ"
export function fold(s) {
  return String(s || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
const lower = (s) => String(s || '').toLowerCase().normalize('NFC');

export function bookOf(key) { return BOOKS[key] ? key : null; }

export async function loadBook(key = 'ls') {
  if (!BOOKS[key]) throw new Error('Không có tuyển tập này.');
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    const r = await fetch(BOOKS[key] + 'index.json');
    if (!r.ok) throw new Error('Không tải được danh sách bài của tuyển tập.');
    const book = await r.json();
    book.key = key;
    for (const s of book.songs) {
      s.ft = fold(s.t); s.fa = fold(s.a); s.ff = fold(s.f); s.lt = lower(s.t); s.lf = lower(s.f);
      s.sec = book.sections[s.c] || '';
    }
    book.byId = new Map(book.songs.map((s) => [String(s.i), s]));
    return book;
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}

// lyrics of every song, fetched the first time someone searches
const lyricsP = new Map();
export function loadLyrics(book) {
  if (!lyricsP.has(book.key)) {
    const p = fetch(BOOKS[book.key] + 'loi.json').then((r) => (r.ok ? r.json() : {})).then((m) => {
      for (const s of book.songs) { const t = m[s.i]; if (t) { s.lyr = t; s.fl = fold(t); s.ll = lower(t); } }
      return true;
    }).catch(() => false);
    lyricsP.set(book.key, p);
  }
  return lyricsP.get(book.key);
}

const has = (hay, words) => words.every((w) => hay.includes(w));

// Songs that match the words typed, best first. Searching a number also finds the page.
export function search(book, q, { section = null } = {}) {
  const list = section === null ? book.songs : book.songs.filter((s) => s.c === section);
  const fq = fold(q);
  if (!fq) return list;
  const words = fq.split(' ');
  const raw = lower(q).trim();
  const page = /^\d{1,4}$/.test(fq) ? +fq : null;
  const out = [];
  for (const s of list) {
    let sc = 0;
    if (s.ft === fq) sc = 100;
    else if (s.ft.startsWith(fq)) sc = 85;
    else if ((' ' + s.ft + ' ').includes(' ' + fq + ' ')) sc = 75;
    else if (s.ft.includes(fq)) sc = 65;
    else if (has(s.ft, words)) sc = 55;
    if (sc < 50 && s.ff) { if (s.ff.includes(fq)) sc = 50; else if (words.length > 1 && has(s.ff, words)) sc = 40; }
    if (sc < 45 && s.fa && (s.fa.includes(fq) || has(s.fa, words))) sc = 45;
    if (sc < 30 && s.fl) { if (s.fl.includes(fq)) sc = 30; else if (words.length > 1 && has(s.fl, words)) sc = 15; }
    if (page !== null && s.n === page) sc = Math.max(sc, 90);
    if (!sc) continue;
    // the same marks as typed rank first ("Chúa" before "chua")
    if (raw && raw !== fq && (s.lt.includes(raw) || s.lf.includes(raw) || (s.ll && s.ll.includes(raw)))) sc += 5;
    out.push({ s, sc });
  }
  out.sort((a, b) => b.sc - a.sc || a.s.t.localeCompare(b.s.t, 'vi'));
  return out.map((o) => o.s);
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Không tải được ảnh trang ' + src.split('/').pop()));
    img.src = src;
  });
}

export const pageSrc = (book, page) => `${BOOKS[book.key]}p/${String(page).padStart(4, '0')}.webp`;

// The parts of the book pages that hold the song, as canvases ready to read.
export async function songCanvases(book, song, onPage) {
  const imgs = new Map();
  const get = (pg) => { if (!imgs.has(pg)) imgs.set(pg, loadImage(pageSrc(book, pg))); return imgs.get(pg); };
  const out = [];
  for (let i = 0; i < song.s.length; i++) {
    onPage?.(i, song.s.length);
    const [pg, y0 = 0, y1 = 1] = song.s[i];
    const img = await get(pg);
    const W = img.naturalWidth, H = img.naturalHeight;
    const top = Math.round(y0 * H), h = Math.max(1, Math.round(y1 * H) - top);
    const c = document.createElement('canvas');
    c.width = W; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, h);
    ctx.drawImage(img, 0, top, W, h, 0, 0, W, h);
    out.push(c);
  }
  return out;
}

// The notes of a song read ahead from the book's own file (missing for a few songs:
// those are read from the pictures on this device instead).
const readings = new Map();
export function songReading(book, song) {
  if (song.nv) return Promise.resolve(null);
  const k = book.key + '-' + song.i;
  if (!readings.has(k)) {
    const p = fetch(`${BOOKS[book.key]}bai/${song.i}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    readings.set(k, p);
    p.then((v) => { if (!v) readings.delete(k); });
  }
  return readings.get(k).then((v) => (v ? JSON.parse(JSON.stringify(v)) : null));
}

// Pages with words only (no staff), shown under the music.
export function extraPages(book, song) {
  return (song.x || []).map(([pg, y0 = 0, y1 = 1]) => ({ src: new URL(pageSrc(book, pg), location.href).href, y0, y1 }));
}
