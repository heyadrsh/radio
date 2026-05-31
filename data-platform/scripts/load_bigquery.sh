#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-radio-analytics-p7-2026}"
LOCATION="${BQ_LOCATION:-asia-south1}"
DATASET="${BQ_DATASET:-radio_analytics}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GEN_DIR="${ROOT_DIR}/.generated/bigquery"

load_table() {
  local table="$1"
  bq --project_id="${PROJECT_ID}" --location="${LOCATION}" load \
    --replace \
    --source_format=NEWLINE_DELIMITED_JSON \
    "${DATASET}.${table}" \
    "${GEN_DIR}/${table}.jsonl" \
    "${ROOT_DIR}/schemas/${table}.json"
}

load_table raw_streaming_events
load_table raw_playlists
load_table raw_playlist_tracks
load_table raw_library_tracks
