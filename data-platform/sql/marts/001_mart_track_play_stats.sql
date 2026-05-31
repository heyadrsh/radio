create or replace table `radio-analytics-p7-2026.radio_analytics.mart_track_play_stats` as
select
  spotify_track_uri,
  any_value(track_name) as track_name,
  any_value(artist_name) as artist_name,
  any_value(album_name) as album_name,
  countif(ms_played >= 30000) as counted_plays,
  count(*) as total_events,
  sum(ms_played) as ms_played,
  round(sum(ms_played) / 1000 / 60 / 60, 4) as hours_played,
  count(distinct local_date) as active_days,
  min(ts) as first_played_at,
  max(ts) as last_played_at,
  countif(skipped) as skipped_events,
  countif(shuffle) as shuffle_events,
  countif(offline) as offline_events,
  countif(incognito_mode) as incognito_events
from `radio-analytics-p7-2026.radio_analytics.raw_streaming_events`
where spotify_track_uri is not null
group by spotify_track_uri;
