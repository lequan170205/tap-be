// Tells the page where the song library lives and whether AI reading is on.
// The Supabase publishable (anon) key is meant to be public: row level security
// in supabase/setup.sql decides what each visitor may read and change.
import { SUPABASE_URL, SUPABASE_KEY, AI_READY, ALLOW_NO_AUTH, send } from '../lib/env.js';

export default function handler(req, res) {
  send(res, 200, {
    supabaseUrl: SUPABASE_URL || null,
    supabaseKey: SUPABASE_KEY || null,
    ai: AI_READY && (!!(SUPABASE_URL && SUPABASE_KEY) || ALLOW_NO_AUTH),
  });
}
