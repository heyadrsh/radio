create or replace table `radio-analytics-p7-2026.radio_analytics.mart_artist_years` as
select
  artist_name,
  local_year,
  countif(ms_played >= 30000) as counted_plays,
  round(sum(ms_played) / 1000 / 60 / 60, 4) as hours_played,
  count(distinct spotify_track_uri) as unique_tracks,
  count(distinct local_date) as active_days
from `radio-analytics-p7-2026.radio_analytics.raw_streaming_events`
where artist_name is not null
group by artist_name, local_year;
