create or replace table `radio-analytics-p7-2026.radio_analytics.mart_daily_listening` as
select
  local_date,
  local_year,
  local_month,
  count(*) as events,
  countif(ms_played >= 30000) as counted_plays,
  round(sum(ms_played) / 1000 / 60 / 60, 4) as hours_played,
  count(distinct spotify_track_uri) as unique_tracks,
  count(distinct artist_name) as unique_artists,
  array_agg(struct(artist_name, plays) order by plays desc limit 10) as top_artists
from (
  select
    *,
    count(*) over (partition by local_date, artist_name) as plays
  from `radio-analytics-p7-2026.radio_analytics.raw_streaming_events`
)
group by local_date, local_year, local_month;
