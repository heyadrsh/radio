import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const radio = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const PAGE = 1000;
const COUNT_MS = 30_000;

async function pagedSelect(client, table, columns, refine = (query) => query) {
  let from = 0;
  const rows = [];

  for (;;) {
    const { data, error } = await refine(
      client.from(table).select(columns).range(from, from + PAGE - 1)
    );

    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }

  return rows;
}

async function readWarehouseBaselines() {
  const projectId = process.env.GCP_PROJECT_ID ?? "radio-analytics-p7-2026";
  const { BigQuery } = await import("@google-cloud/bigquery");
  const bigquery = new BigQuery({ projectId });
  const [rows] = await bigquery.query({
    query: `
      select spotify_track_uri, counted_plays
      from \`${projectId}.radio_analytics.mart_track_play_stats\`
      where counted_plays > 0
    `,
    location: process.env.BIGQUERY_LOCATION ?? "asia-south1",
  });

  return new Map(rows.map((row) => [row.spotify_track_uri, Number(row.counted_plays)]));
}

async function readLegacySupabaseBaselines() {
  const url = process.env.SPOTIFY_DATA_SUPABASE_URL;
  const key = process.env.SPOTIFY_DATA_SUPABASE_ANON_KEY;
  if (!url || !key) return null;

  const history = createClient(url, key, { auth: { persistSession: false } });
  const streams = await pagedSelect(history, "streams", "spotify_uri, ms_played", (query) =>
    query.gte("ms_played", COUNT_MS)
  );

  const playsByUri = new Map();
  for (const stream of streams) {
    if (!stream.spotify_uri) continue;
    playsByUri.set(stream.spotify_uri, (playsByUri.get(stream.spotify_uri) ?? 0) + 1);
  }

  return playsByUri;
}

async function readBaselines() {
  try {
    return await readWarehouseBaselines();
  } catch (error) {
    console.warn("BigQuery baseline unavailable, falling back to spotify-history Supabase.");
    const fallback = await readLegacySupabaseBaselines();
    if (fallback) return fallback;
    throw error;
  }
}

async function main() {
  const playsByUri = await readBaselines();
  console.log(`distinct counted-play URIs: ${playsByUri.size}`);

  const tracks = await pagedSelect(radio, "tracks", "id, spotify_uri");
  const rows = tracks
    .map((track) => ({
      track_id: track.id,
      historical_plays: track.spotify_uri ? playsByUri.get(track.spotify_uri) ?? 0 : 0,
      source: "spotify_export",
      updated_at: new Date().toISOString(),
    }))
    .filter((row) => row.historical_plays > 0);

  console.log(`tracks with a baseline: ${rows.length}`);

  for (let index = 0; index < rows.length; index += PAGE) {
    const batch = rows.slice(index, index + PAGE);
    const { error } = await radio
      .from("track_play_baseline")
      .upsert(batch, { onConflict: "track_id" });

    if (error) throw error;
    console.log(`upserted ${Math.min(index + PAGE, rows.length)}/${rows.length}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
