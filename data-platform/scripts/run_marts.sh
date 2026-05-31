#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-radio-analytics-p7-2026}"
LOCATION="${BQ_LOCATION:-asia-south1}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for sql in "${ROOT_DIR}"/sql/marts/*.sql; do
  echo "Running ${sql}"
  bq --project_id="${PROJECT_ID}" --location="${LOCATION}" query --use_legacy_sql=false < "${sql}"
done
