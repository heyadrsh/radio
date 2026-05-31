-- Optional audio layer. Metadata in tracks remains the source of truth; rows here
-- only say which playable source should be used for a given track.

create table if not exists public.track_audio (
  track_id bigint not null references public.tracks(id) on delete cascade,
  provider text not null default 'r2',
  object_key text,
  url text,
  duration_ms integer,
  bitrate_kbps integer,
  status text not null default 'ready',
  added_at timestamptz not null default now(),
  primary key (track_id, provider),
  constraint track_audio_provider_check check (provider in ('r2', 'youtube', 'apple_preview')),
  constraint track_audio_status_check check (status in ('ready', 'processing', 'missing')),
  constraint track_audio_has_location check (object_key is not null or url is not null or status <> 'ready')
);

create index if not exists track_audio_ready_idx
  on public.track_audio (track_id)
  where status = 'ready';

alter table public.track_audio enable row level security;

drop policy if exists "Anyone can read ready track audio" on public.track_audio;
create policy "Anyone can read ready track audio"
  on public.track_audio for select
  to anon, authenticated
  using (status = 'ready');

drop policy if exists "Hosts can manage track audio" on public.track_audio;
create policy "Hosts can manage track audio"
  on public.track_audio for all
  to authenticated
  using (exists (select 1 from public.users where auth_id = auth.uid() and is_host = true))
  with check (exists (select 1 from public.users where auth_id = auth.uid() and is_host = true));
