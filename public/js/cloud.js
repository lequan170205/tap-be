// Shared song library (Supabase), and optional AI reading through this site's own server.
// Inside Claude (window.claude) none of this is used: the page reads with
// Claude's built-in sample() and keeps songs in the browser only.

const SUPABASE_ESM = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
const BUCKET = 'sheets';
const LIST_COLS = 'id,title,author,parts,page_count,thumb,created_at,owner';

let sb = null;
let readyP = null;

export function initCloud() {
  if (readyP) return readyP;
  readyP = (async () => {
    if (window.claude) return { library: false, ai: false, why: 'claude' };
    let cfg;
    try {
      const r = await fetch('/api/config', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      cfg = await r.json();
    } catch (e) {
      return { library: false, ai: false, why: 'no_server' };
    }
    if (cfg.supabaseUrl && cfg.supabaseKey) {
      try {
        const { createClient } = await import(SUPABASE_ESM);
        sb = createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'tapbe-auth' } });
      } catch (e) {
        console.error(e);
        sb = null;
      }
    }
    return { library: !!sb, ai: !!cfg.ai, why: sb ? null : 'no_db' };
  })();
  return readyP;
}

function fail(msg, code) { const e = new Error(msg); if (code) e.code = code; e.fromServer = true; return e; }

export async function myId() {
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.user?.id || null;
}

// Every browser gets a hidden (anonymous) account the first time it posts or uses AI.
export async function ensureUser() {
  if (!sb) throw fail('Thư viện chưa được nối với Supabase.', 'no_db');
  const { data } = await sb.auth.getSession();
  if (data.session) return data.session;
  const r = await sb.auth.signInAnonymously();
  if (r.error) {
    if (/anonymous/i.test(r.error.message)) throw fail('Supabase chưa bật "Allow anonymous sign-ins", nên chưa đăng bài hay dùng AI được.', 'login');
    throw fail('Không đăng nhập được: ' + r.error.message, 'login');
  }
  return r.data.session;
}

// ---------------------------------------------------------------- library
export async function listSongs({ q = '', before = null, limit = 24 } = {}) {
  let qy = sb.from('songs').select(LIST_COLS).order('created_at', { ascending: false }).limit(limit);
  const term = q.trim().replace(/[\\%_]/g, (m) => '\\' + m);
  if (term) qy = qy.ilike('title', `%${term}%`);
  if (before) qy = qy.lt('created_at', before);
  const { data, error } = await qy;
  if (error) throw fail('Không tải được thư viện: ' + error.message);
  return data;
}

export async function getSong(id) {
  const { data, error } = await sb.from('songs').select('*').eq('id', id).maybeSingle();
  if (error) throw fail('Không mở được bài: ' + error.message);
  if (!data) throw fail('Không tìm thấy bài này. Có thể người đăng đã xoá.', 'not_found');
  return data;
}

function rowOf(song, title) {
  const data = JSON.parse(JSON.stringify(song));
  data.title = title;
  return {
    title,
    parts: (song.parts || []).map((p) => String(p.name).slice(0, 60)).slice(0, 12),
    page_count: song.pages.length,
    thumb: song.pages[0]?.src || null,
    data,
  };
}

const publicPrefix = () => sb.storage.from(BUCKET).getPublicUrl('').data.publicUrl.replace(/\/+$/, '') + '/';

// Pictures that are not yet in this browser's own folder are uploaded there.
async function uploadPages(song, uid, songId, onStatus) {
  const mine = publicPrefix() + uid + '/';
  for (let i = 0; i < song.pages.length; i++) {
    const page = song.pages[i];
    if (page.src.startsWith(mine)) continue;
    onStatus?.(`Đang tải ảnh trang ${i + 1}/${song.pages.length} lên…`);
    const blob = await (await fetch(page.src)).blob();
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${uid}/${songId}/p${i + 1}-${Date.now().toString(36)}.${ext}`;
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || 'image/jpeg', cacheControl: '31536000', upsert: false });
    if (error) throw fail('Không tải được ảnh lên: ' + error.message);
    page.src = sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }
}

export async function publishSong(song, { title, author, onStatus } = {}) {
  const session = await ensureUser();
  const uid = session.user.id;
  const id = crypto.randomUUID();
  const copy = JSON.parse(JSON.stringify(song));
  await uploadPages(copy, uid, id, onStatus);
  onStatus?.('Đang lưu bài vào thư viện…');
  const row = { id, ...rowOf(copy, title), author: author || null };
  const { error } = await sb.from('songs').insert(row);
  if (error) throw fail('Không đăng được bài: ' + error.message);
  return { id, song: copy };
}

export async function updateSong(id, song, { title } = {}) {
  const session = await ensureUser();
  const copy = JSON.parse(JSON.stringify(song));
  await uploadPages(copy, session.user.id, id);
  const { data, error } = await sb.from('songs').update(rowOf(copy, title)).eq('id', id).select('id');
  if (error) throw fail('Không lưu được: ' + error.message);
  if (!data?.length) throw fail('Bài này do máy khác đăng nên máy này không sửa được.', 'not_owner');
  return copy;
}

export async function deleteSong(id, song) {
  const session = await ensureUser();
  const { data, error } = await sb.from('songs').delete().eq('id', id).select('id');
  if (error) throw fail('Không xoá được: ' + error.message);
  if (!data?.length) throw fail('Bài này do máy khác đăng nên máy này không xoá được.', 'not_owner');
  const mine = publicPrefix() + session.user.id + '/';
  const paths = song.pages.map((p) => p.src).filter((s) => s.startsWith(mine)).map((s) => decodeURIComponent(s.slice(publicPrefix().length).split('?')[0]));
  if (paths.length) await sb.storage.from(BUCKET).remove(paths);
}

// ---------------------------------------------------------------- AI reading
// Same shape as Claude's sample(): sample(prompt | messages, { images, signal }) -> { text }
const b64 = new WeakMap();
function toBase64(blob) {
  if (!b64.has(blob)) b64.set(blob, new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1]);
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(blob);
  }));
  return b64.get(blob);
}
// Whole answers (with their reasoning) by their text, so a follow-up can pass them back.
const answers = new Map();

export async function sample(input, { images = [], signal } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (sb) headers.authorization = 'Bearer ' + (await ensureUser()).access_token;
  const turns = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
  const messages = turns.map((m) => (m.role === 'assistant' && answers.has(m.content) ? { role: 'assistant', content: answers.get(m.content) } : m));
  const imgs = await Promise.all(images.map(async (b) => ({ media_type: b.type || 'image/png', data: await toBase64(b) })));
  let r;
  try {
    r = await fetch('/api/read', { method: 'POST', headers, body: JSON.stringify({ messages, images: imgs }), signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw fail('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.', 'network');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(j.error || `Máy chủ báo lỗi ${r.status}.`, ['quota', 'busy'].includes(j.code) ? 'rate_limited' : (j.code || 'server'));
  if (Array.isArray(j.content)) answers.set(j.text, j.content);
  return { text: j.text || '' };
}
