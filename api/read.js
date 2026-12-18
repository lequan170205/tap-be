// Reads one system (one line of staves) of a score with Claude.
// The page finds the noteheads itself and sends two pictures of the system
// (plain, and with numbered circles on the noteheads) plus its instructions.
// This function checks that the visitor is signed in and has calls left today,
// then forwards the request to Claude: with the server's Claude API key, or through
// Vercel AI Gateway when there is none (see lib/env.js).
import Anthropic from '@anthropic-ai/sdk';
import {
  SUPABASE_URL, SUPABASE_KEY, AI_READY, DIRECT_AI, GATEWAY_URL, GATEWAY_KEY,
  ALLOW_NO_AUTH, MODEL, EFFORT, send, readJson,
} from '../lib/env.js';

const directClient = DIRECT_AI ? new Anthropic() : null;

// Vercel passes each request a fresh OIDC token and renews it within the hour,
// so a gateway client is made for every request.
function clientFor(req) {
  if (directClient) return directClient;
  const token = GATEWAY_KEY || req.headers['x-vercel-oidc-token'] || process.env.VERCEL_OIDC_TOKEN;
  return AI_READY && token ? new Anthropic({ apiKey: token, baseURL: GATEWAY_URL }) : null;
}

const SYSTEM = 'You read printed choir sheet music from images for a singing practice app. Follow the user\'s format exactly and reply with JSON only.';
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ASSISTANT_BLOCKS = new Set(['thinking', 'redacted_thinking', 'text']);
// Server-side refusal fallback is offered on these models, on the Claude API itself.
const FALLBACKS_OK = DIRECT_AI && /^claude-(opus-5|sonnet-5-5|fable-5|mythos-5)/.test(MODEL);

class BadInput extends Error {}

function buildMessages(body) {
  const { messages, images = [] } = body || {};
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 5) throw new BadInput('messages must hold 1 to 5 turns');
  if (!Array.isArray(images) || images.length > 2) throw new BadInput('at most 2 images');
  const imgBlocks = images.map((im) => {
    if (!im || !IMAGE_TYPES.has(im.media_type) || typeof im.data !== 'string' || im.data.length > 4_000_000 || !/^[A-Za-z0-9+/=]+$/.test(im.data.slice(0, 200)))
      throw new BadInput('bad image');
    return { type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } };
  });
  return messages.map((m, i) => {
    const role = i % 2 === 0 ? 'user' : 'assistant';
    if (!m || m.role !== role) throw new BadInput('turns must alternate, starting with the user');
    if (role === 'user') {
      if (typeof m.content !== 'string' || !m.content || m.content.length > 30000) throw new BadInput('bad user turn');
      return { role, content: i === 0 ? [...imgBlocks, { type: 'text', text: m.content }] : m.content };
    }
    if (typeof m.content === 'string') {
      if (m.content.length > 60000) throw new BadInput('assistant turn too long');
      return { role, content: m.content };
    }
    // An earlier answer of this function, passed back unchanged so its reasoning is kept.
    if (!Array.isArray(m.content) || !m.content.length || m.content.length > 20 || !m.content.every((b) => b && ASSISTANT_BLOCKS.has(b.type)))
      throw new BadInput('bad assistant turn');
    return { role, content: m.content };
  });
}

async function takeCall(token) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/take_ai_call`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{}',
  });
  if (r.status === 401 || r.status === 403) return 'auth';
  if (!r.ok) throw new Error(`Supabase answered ${r.status} to the AI quota check: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()) === true ? 'ok' : 'limit';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const client = clientFor(req);
  if (!client) return send(res, 503, { code: 'no_ai', error: 'Máy chủ chưa nối được với Claude (chưa có ANTHROPIC_API_KEY hay Vercel AI Gateway).' });

  let messages;
  try { messages = buildMessages(await readJson(req)); }
  catch (e) { return send(res, 400, { code: 'bad_input', error: e instanceof BadInput ? e.message : 'invalid JSON' }); }

  if (SUPABASE_URL && SUPABASE_KEY) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return send(res, 401, { code: 'login', error: 'Cần đăng nhập để dùng AI.' });
    let q;
    try { q = await takeCall(token); }
    catch (e) { console.error(e); return send(res, 502, { code: 'quota_check', error: 'Không kiểm tra được lượt dùng AI.' }); }
    if (q === 'auth') return send(res, 401, { code: 'login', error: 'Phiên đăng nhập đã hết hạn, hãy tải lại trang.' });
    if (q === 'limit') return send(res, 429, { code: 'quota', error: 'Hôm nay đã dùng hết lượt AI đọc bản nhạc. Hãy thử lại vào ngày mai.' });
  } else if (!ALLOW_NO_AUTH) {
    return send(res, 503, { code: 'no_db', error: 'Máy chủ chưa nối Supabase, nên chưa mở AI cho người dùng.' });
  }

  try {
    const params = {
      model: MODEL,
      max_tokens: 64000,
      thinking: { type: 'adaptive' },
      output_config: { effort: EFFORT },
      system: SYSTEM,
      messages,
    };
    const stream = FALLBACKS_OK
      ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : client.messages.stream(params);
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') return send(res, 502, { code: 'refused', error: 'AI từ chối đọc hệ khuông này.' });
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    // Hand back the whole answer (with its thinking) so a follow-up correction can include it.
    // Not through the gateway: it may send the follow-up to another provider (Bedrock,
    // Vertex), which would not accept these thinking blocks. The text alone is sent back then.
    const plain = DIRECT_AI && msg.content.every((b) => ASSISTANT_BLOCKS.has(b.type));
    return send(res, 200, { text, content: plain ? msg.content : null, stop: msg.stop_reason });
  } catch (e) {
    console.error(e);
    if (e instanceof Anthropic.RateLimitError) return send(res, 429, { code: 'busy', error: 'AI đang quá tải. Hãy thử lại sau ít phút.' });
    if (e instanceof Anthropic.APIError && e.status === 402) return send(res, 503, { code: 'no_ai', error: 'Đã hết tín dụng AI trên Vercel AI Gateway. Chủ trang cần nạp thêm hoặc chờ lượt miễn phí tháng sau.' });
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      return send(res, 500, { code: 'server_key', error: DIRECT_AI ? 'Khoá Claude API của máy chủ không dùng được.' : 'Máy chủ không đăng nhập được Vercel AI Gateway.' });
    }
    if (e instanceof Anthropic.BadRequestError) return send(res, 400, { code: 'bad_request', error: 'Yêu cầu gửi AI không hợp lệ: ' + e.message });
    if (e instanceof Anthropic.APIError) return send(res, 502, { code: 'api', error: `Lỗi từ Claude API (${e.status ?? 'mạng'}).` });
    return send(res, 500, { code: 'server', error: 'Lỗi máy chủ.' });
  }
}
