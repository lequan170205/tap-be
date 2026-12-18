// Settings read from the Vercel project's environment variables.
// The Supabase variables accept the names the Vercel Supabase integration sets.

const env = process.env;

export const SUPABASE_URL = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
export const SUPABASE_KEY = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY
  || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

// Claude is called directly when ANTHROPIC_API_KEY is set. Otherwise, on Vercel, it goes
// through Vercel AI Gateway, billed to the Vercel team: the gateway accepts the project's
// own OIDC token, so no key is needed. TAPBE_AI_GATEWAY=0 turns the gateway off.
export const DIRECT_AI = !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
export const GATEWAY_URL = env.TAPBE_AI_GATEWAY_URL || 'https://ai-gateway.vercel.sh';
export const GATEWAY_KEY = env.AI_GATEWAY_API_KEY || '';
export const GATEWAY = !DIRECT_AI && env.TAPBE_AI_GATEWAY !== '0'
  && !!(GATEWAY_KEY || env.VERCEL === '1' || env.VERCEL_OIDC_TOKEN);
export const AI_READY = DIRECT_AI || GATEWAY;
export const MODEL = env.TAPBE_AI_MODEL || (GATEWAY ? 'anthropic/claude-opus-5.5' : 'claude-opus-5-5');
export const EFFORT = env.TAPBE_AI_EFFORT || 'high';

// For trying the site without Supabase on your own computer only.
export const ALLOW_NO_AUTH = env.ALLOW_AI_WITHOUT_LOGIN === '1';

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString('utf8') || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
