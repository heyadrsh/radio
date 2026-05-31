create or replace table `radio-analytics-p7-2026.radio_analytics.mart_playlist_overlap` as
with pairs as (
  select
    a.playlist_export_id as playlist_a_id,
    any_value(a.playlist_name) as playlist_a_name,
    b.playlist_export_id as playlist_b_id,
    any_value(b.playlist_name) as playlist_b_name,
    count(distinct a.spotify_track_uri) as shared_tracks
  from `radio-analytics-p7-2026.radio_analytics.raw_playlist_tracks` a
  join `radio-analytics-p7-2026.radio_analytics.raw_playlist_tracks` b
    on a.spotify_track_uri = b.spotify_track_uri
   and a.playlist_export_id < b.playlist_export_id
  where a.spotify_track_uri is not null
  group by a.playlist_export_id, b.playlist_export_id
),
sizes as (
  select playlist_export_id, count(distinct spotify_track_uri) as track_count
  from `radio-analytics-p7-2026.radio_analytics.raw_playlist_tracks`
  where spotify_track_uri is not null
  group by playlist_export_id
)
select
  p.*,
  sa.track_count as playlist_a_tracks,
  sb.track_count as playlist_b_tracks,
  round(shared_tracks / greatest(sa.track_count, sb.track_count), 4) as overlap_ratio
from pairs p
join sizes sa on sa.playlist_export_id = p.playlist_a_id
join sizes sb on sb.playlist_export_id = p.playlist_b_id;
