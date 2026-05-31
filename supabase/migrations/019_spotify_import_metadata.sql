-- Make the Spotify export a first-class catalog source, not just a warehouse
-- sidecar. These fields keep import identity and host listening depth in the app.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tracks_spotify_uri_key'
      and conrelid = 'public.tracks'::regclass
  ) then
    alter table public.tracks
      add constraint tracks_spotify_uri_key unique (spotify_uri);
  end if;
end $$;

alter table public.playlists
  add column if not exists spotify_export_id text,
  add column if not exists source text,
  add column if not exists spotify_last_modified_date date,
  add column if not exists spotify_item_count integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'playlists_spotify_export_id_key'
      and conrelid = 'public.playlists'::regclass
  ) then
    alter table public.playlists
      add constraint playlists_spotify_export_id_key unique (spotify_export_id);
  end if;
end $$;

alter table public.track_play_baseline
  add column if not exists historical_ms_played bigint not null default 0,
  add column if not exists historical_hours_played numeric(12, 4) not null default 0,
  add column if not exists historical_total_events integer not null default 0,
  add column if not exists historical_active_days integer not null default 0,
  add column if not exists first_played_at timestamptz,
  add column if not exists last_played_at timestamptz;

drop view if exists public.track_play_summary;

create or replace view public.track_play_summary as
with listen_rollup as (
  select
    track_id,
    count(*) filter (where reached_30s and is_audio and is_owner) as owner_plays,
    count(*) filter (where reached_30s and is_audio) as in_app_plays,
    count(*) filter (where reached_30s and is_audio and not is_owner) as friend_plays,
    coalesce(sum(listened_ms) filter (where is_audio and is_owner), 0) as owner_ms_played,
    coalesce(sum(listened_ms) filter (where is_audio), 0) as in_app_ms_played,
    max(updated_at) filter (where reached_30s and is_audio) as last_listened_at
  from public.listen_events
  group by track_id
)
select
  t.id as track_id,
  coalesce(b.historical_plays, 0)
    + coalesce(l.owner_plays, 0)
    + coalesce(c.host_plays, 0) as lifetime_plays,
  coalesce(b.historical_plays, 0) as lifetime_plays_frozen,
  coalesce(l.in_app_plays, 0)
    + coalesce(c.total_plays, 0) as in_app_plays,
  coalesce(l.friend_plays, 0)
    + greatest(coalesce(c.total_plays, 0) - coalesce(c.host_plays, 0), 0) as in_app_plays_friends,
  coalesce(b.historical_plays, 0) as historical_plays,
  coalesce(b.historical_ms_played, 0) as historical_ms_played,
  coalesce(b.historical_hours_played, 0) as historical_hours_played,
  coalesce(b.historical_total_events, 0) as historical_total_events,
  coalesce(b.historical_active_days, 0) as historical_active_days,
  b.first_played_at as historical_first_played_at,
  b.last_played_at as historical_last_played_at,
  coalesce(l.owner_plays, 0)
    + coalesce(c.host_plays, 0) as owner_in_app_plays,
  coalesce(b.historical_plays, 0)
    + coalesce(l.owner_plays, 0)
    + coalesce(c.host_plays, 0) as owner_lifetime_plays,
  coalesce(l.owner_ms_played, 0) as owner_in_app_ms_played,
  coalesce(b.historical_ms_played, 0)
    + coalesce(l.owner_ms_played, 0) as owner_lifetime_ms_played,
  round((coalesce(b.historical_ms_played, 0) + coalesce(l.owner_ms_played, 0))::numeric / 3600000, 4)
    as owner_lifetime_hours_played,
  nullif(
    greatest(
      coalesce(b.last_played_at, 'epoch'::timestamptz),
      coalesce(l.last_listened_at, 'epoch'::timestamptz),
      coalesce(c.last_played_at, 'epoch'::timestamptz)
    ),
    'epoch'::timestamptz
  ) as last_played_at
from public.tracks t
left join public.track_play_baseline b on b.track_id = t.id
left join listen_rollup l on l.track_id = t.id
left join public.track_play_counts c on c.track_id = t.id;

grant select on public.track_play_summary to anon, authenticated;
