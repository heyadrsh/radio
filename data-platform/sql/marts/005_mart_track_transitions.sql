create or replace table `radio-analytics-p7-2026.radio_analytics.mart_track_transitions` as
with ordered as (
  select
    spotify_track_uri,
    track_name,
    artist_name,
    ts,
    lead(spotify_track_uri) over (order by ts) as next_spotify_track_uri,
    lead(track_name) over (order by ts) as next_track_name,
    lead(artist_name) over (order by ts) as next_artist_name,
    timestamp_diff(lead(ts) over (order by ts), ts, minute) as gap_minutes
  from `radio-analytics-p7-2026.radio_analytics.raw_streaming_events`
  where spotify_track_uri is not null
)
select
  spotify_track_uri,
  any_value(track_name) as track_name,
  any_value(artist_name) as artist_name,
  next_spotify_track_uri,
  any_value(next_track_name) as next_track_name,
  any_value(next_artist_name) as next_artist_name,
  count(*) as transition_count
from ordered
where next_spotify_track_uri is not null
  and gap_minutes between 0 and 30
group by spotify_track_uri, next_spotify_track_uri;
