-- Tập bè: run this once in the Supabase SQL Editor (safe to run again).
-- It creates the shared song library, the bucket for sheet pictures,
-- the access rules, and a daily cap on AI reading.
--
-- Also turn on: Authentication > Sign In / Providers > "Allow anonymous sign-ins".
-- Each browser then gets its own hidden account, so people can post without
-- making an account, and only the browser that posted a song can change it.

-- ---------------------------------------------------------------- songs
create table if not exists public.songs (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 200),
  author      text check (author is null or char_length(author) <= 60),
  parts       text[] not null default '{}' check (cardinality(parts) <= 12),
  page_count  int not null default 1 check (page_count between 1 and 12),
  thumb       text check (thumb is null or char_length(thumb) <= 1000),
  data        jsonb not null check (pg_column_size(data) < 4000000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists songs_created_at_idx on public.songs (created_at desc);
create index if not exists songs_owner_idx on public.songs (owner);

create or replace function public.songs_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.owner := old.owner;          -- a song can't be handed to someone else
  new.created_at := old.created_at;
  return new;
end $$;

drop trigger if exists songs_touch on public.songs;
create trigger songs_touch before update on public.songs
  for each row execute function public.songs_touch();

alter table public.songs enable row level security;

drop policy if exists "Anyone can read songs" on public.songs;
create policy "Anyone can read songs" on public.songs
  for select to anon, authenticated using (true);

drop policy if exists "Signed-in people add their own songs" on public.songs;
create policy "Signed-in people add their own songs" on public.songs
  for insert to authenticated with check (owner = (select auth.uid()));

drop policy if exists "Owners change their songs" on public.songs;
create policy "Owners change their songs" on public.songs
  for update to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

drop policy if exists "Owners delete their songs" on public.songs;
create policy "Owners delete their songs" on public.songs
  for delete to authenticated using (owner = (select auth.uid()));

grant select on public.songs to anon, authenticated;
grant insert, update, delete on public.songs to authenticated;

-- ---------------------------------------------------------------- sheet pictures
-- Public bucket: anyone can view a picture by its link.
-- Files go in a folder named after the uploader's account id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sheets', 'sheets', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Upload sheet pictures to own folder" on storage.objects;
create policy "Upload sheet pictures to own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'sheets' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "See own sheet pictures" on storage.objects;
create policy "See own sheet pictures" on storage.objects
  for select to authenticated
  using (bucket_id = 'sheets' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Delete own sheet pictures" on storage.objects;
create policy "Delete own sheet pictures" on storage.objects
  for delete to authenticated
  using (bucket_id = 'sheets' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------- AI reading cap
-- Every call the website makes to Claude costs money on your Claude API account.
-- take_ai_call() is asked before each call. Change the two numbers to suit you:
--   per_person: calls one browser may make per day (one system of a score is 1 to 3 calls)
--   per_day:    calls all visitors together may make per day
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null default current_date,
  calls   int  not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;   -- no policies: only the function below uses it
revoke all on public.ai_usage from anon, authenticated;

create or replace function public.take_ai_call() returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  per_person constant int := 60;
  per_day    constant int := 400;
  me    uuid := auth.uid();
  mine  int;
  total int;
begin
  if me is null then return false; end if;
  perform pg_advisory_xact_lock(hashtext('take_ai_call'));
  select coalesce(sum(calls), 0) into total from public.ai_usage where day = current_date;
  select calls into mine from public.ai_usage where user_id = me and day = current_date;
  if total >= per_day or coalesce(mine, 0) >= per_person then return false; end if;
  insert into public.ai_usage (user_id, day, calls) values (me, current_date, 1)
  on conflict (user_id, day) do update set calls = public.ai_usage.calls + 1;
  return true;
end $$;

revoke all on function public.take_ai_call() from public, anon;
grant execute on function public.take_ai_call() to authenticated;
