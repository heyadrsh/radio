-- Historical Spotify plays are a baseline. The existing track_play_counts table
-- remains intact for legacy in-app counts; this view joins both worlds.

create table if not exists public.track_play_baseline (
  track_id bigint primary key references public.tracks(id) on delete cascade,
  historical_plays integer not null default 0,
  source text not null default 'spotify_export',
  updated_at timestamptz not null default now(),
  constraint track_play_baseline_historical_plays_check check (historical_plays >= 0)
);

create or replace view public.track_play_summary as
with listen_rollup as (
  select
    track_id,
    count(*) filter (where reached_30s and is_audio and is_owner) as owner_plays,
    count(*) filter (where reached_30s and is_audio) as in_app_plays,
    count(*) filter (where reached_30s and is_audio and not is_owner) as friend_plays,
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
  coalesce(l.owner_plays, 0)
    + coalesce(c.host_plays, 0) as owner_in_app_plays,
  greatest(l.last_listened_at, c.last_played_at) as last_played_at
from public.tracks t
left join public.track_play_baseline b on b.track_id = t.id
left join listen_rollup l on l.track_id = t.id
left join public.track_play_counts c on c.track_id = t.id;

grant select on public.track_play_summary to anon, authenticated;
