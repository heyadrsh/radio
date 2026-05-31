# Radio Analytics Platform

GCP-first analytics layer for the radio app and Sarthak's Spotify export.

## Current GCP State

- Project: `radio-analytics-p7-2026`
- Region/location: `asia-south1`
- BigQuery dataset: `radio_analytics`
- Raw bucket: `gs://radio-analytics-p7-2026-raw/raw/spotify_export/`
- Enabled APIs: BigQuery, Dataform, Pub/Sub, IAM, Storage, Cloud Run, Cloud Scheduler, Dataflow, Artifact Registry, Cloud Build

The warehouse can load local files directly into BigQuery now. The generated files are also staged in Cloud Storage as the raw landing area for scheduled jobs.

## Data Shape

Raw tables:

- `raw_streaming_events`: one row per Spotify play event, with IP addresses intentionally omitted.
- `raw_playlists`: one row per exported Spotify playlist.
- `raw_playlist_tracks`: one row per track in each exported Spotify playlist.
- `raw_library_tracks`: one row per saved-library track.

Marts:

- `mart_track_play_stats`
- `mart_artist_years`
- `mart_daily_listening`
- `mart_playlist_overlap`
- `mart_track_transitions`

## Generate Local Load Files

From the repo root:

```bash
python3 data-platform/scripts/prepare_spotify_export.py \
  --export-root ../extracted_analysis \
  --out data-platform/.generated/bigquery
```

## Load BigQuery

```bash
data-platform/scripts/load_bigquery.sh
```

## Build Marts

```bash
data-platform/scripts/run_marts.sh
```

## App Integration

The Next.js app reads the warehouse baseline through Supabase:

1. Apply `supabase/migrations/016_track_audio.sql` through `018_play_baseline_and_summary.sql`.
2. Run `node scripts/seed/backfill-play-baseline.mjs` to upsert BigQuery counted plays into `track_play_baseline`.
3. Add `track_audio` rows for uploaded R2 audio. Tracks without a ready row stay visible and run in timer mode.

For the fuller app import, apply migrations through
`019_spotify_import_metadata.sql`, then run:

```bash
npm run import:spotify -- --cloud-run-env
```

That imports the Spotify-backed catalog into Supabase: artists, tracks,
playlists, playlist membership, saved library, historical host play counts and
hours, and best-effort R2 audio matches.

## Later, For Automation

1. Deploy a Cloud Run job for reverse-ETL into Supabase.
2. Schedule it with Cloud Scheduler.
3. Move SQL into a managed Dataform repository.
