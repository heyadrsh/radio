-- Session-level listen tracking. A counted play is an audio listen that reaches
-- 30 seconds; timer-mode exposure is kept but never counted as a play.

create extension if not exists "pgcrypto";

create table if not exists public.listen_events (
  id uuid primary key default gen_random_uuid(),
  user_id bigint not null references public.users(id) on delete cascade,
  is_owner boolean not null default false,
  track_id bigint not null references public.tracks(id) on delete cascade,
  channel_id bigint references public.channels(id) on delete set null,
  session_id uuid not null,
  source text not null default 'r2',
  is_audio boolean not null default true,
  listened_ms integer not null default 0,
  reached_30s boolean not null default false,
  completed boolean not null default false,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz,
  unique (user_id, track_id, session_id),
  constraint listen_events_source_check check (source in ('r2', 'youtube', 'apple_preview', 'legacy', 'timer')),
  constraint listen_events_listened_ms_check check (listened_ms >= 0),
  constraint listen_events_timer_not_counted check (is_audio or not reached_30s)
);

create index if not exists listen_events_track_counted_idx
  on public.listen_events (track_id)
  where reached_30s and is_audio;

create index if not exists listen_events_user_idx
  on public.listen_events (user_id, started_at desc);

create index if not exists listen_events_channel_idx
  on public.listen_events (channel_id, started_at desc)
  where channel_id is not null;

alter table public.listen_events enable row level security;

drop policy if exists "Users can read own listen events" on public.listen_events;
create policy "Users can read own listen events"
  on public.listen_events for select
  to authenticated
  using (user_id = (select id from public.users where auth_id = auth.uid()));

drop policy if exists "Users can insert own listen events" on public.listen_events;
create policy "Users can insert own listen events"
  on public.listen_events for insert
  to authenticated
  with check (user_id = (select id from public.users where auth_id = auth.uid()));

drop policy if exists "Users can update own listen events" on public.listen_events;
create policy "Users can update own listen events"
  on public.listen_events for update
  to authenticated
  using (user_id = (select id from public.users where auth_id = auth.uid()))
  with check (user_id = (select id from public.users where auth_id = auth.uid()));
