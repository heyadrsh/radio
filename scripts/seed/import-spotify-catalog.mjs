import dotenv from "dotenv";
import { execFileSync } from "node:child_process";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { BigQuery } from "@google-cloud/bigquery";
import { createClient } from "@supabase/supabase-js";

dotenv.config({ path: ".env.local" });

const PAGE = 1000;
const BATCH = 500;

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const useCloudRunEnv = args.has("--cloud-run-env");
const skipR2 = args.has("--skip-r2");

function loadCloudRunEnv() {
  const raw = execFileSync(
    "gcloud",
    [
      "run",
      "services",
      "describe",
      process.env.CLOUD_RUN_SERVICE || "radio-analytics-platform",
      "--region",
      process.env.CLOUD_RUN_REGION || "asia-south1",
      "--project",
      process.env.GCP_PROJECT_ID || "radio-analytics-p7-2026",
      "--format=json",
    ],
    { encoding: "utf8" }
  );
  const service = JSON.parse(raw);
  const env = Object.fromEntries(
    service.spec.template.spec.containers[0].env.map(({ name, value }) => [name, value])
  );
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
  }
}

if (useCloudRunEnv) loadCloudRunEnv();

const projectId = process.env.GCP_PROJECT_ID || "radio-analytics-p7-2026";
const location = process.env.BIGQUERY_LOCATION || "asia-south1";
const dataset = process.env.BIGQUERY_DATASET || "radio_analytics";
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const bigquery = new BigQuery({ projectId });

function slugify(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "unknown";
}

function normalize(value) {
  return slugify(value)
    .replace(/\bofficial\b/g, "")
    .replace(/\baudio\b/g, "")
    .replace(/\bvideo\b/g, "")
    .replace(/\blyrics?\b/g, "")
    .replace(/\bkbps\b/g, "")
    .replace(/\b128\b/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function spotifyId(uri) {
  return uri?.split(":").pop() || null;
}

function toIso(value) {
  if (!value) return null;
  const raw = typeof value === "object" && "value" in value ? value.value : value;
  const date = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toDateValue(value) {
  if (!value) return null;
  const raw = typeof value === "object" && "value" in value ? value.value : value;
  return String(raw).slice(0, 10);
}

async function query(sql) {
  const [rows] = await bigquery.query({ query: sql, location });
  return rows;
}

async function batch(rows, fn) {
  for (let index = 0; index < rows.length; index += BATCH) {
    await fn(rows.slice(index, index + BATCH), index);
  }
}

async function fetchAll(table, columns, refine = (query) => query) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await refine(
      supabase.from(table).select(columns).range(from, from + PAGE - 1)
    );
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

async function upsert(table, rows, options) {
  if (rows.length === 0 || dryRun) return;
  await batch(rows, async (slice) => {
    const { error } = await supabase.from(table).upsert(slice, options);
    if (error) throw new Error(`${table}: ${error.message}`);
  });
}

async function insertIgnore(table, rows, options) {
  if (rows.length === 0 || dryRun) return;
  await batch(rows, async (slice) => {
    const { error } = await supabase.from(table).upsert(slice, {
      ...options,
      ignoreDuplicates: true,
    });
    if (error) throw new Error(`${table}: ${error.message}`);
  });
}

async function getCatalog() {
  return query(`
    with unioned as (
      select spotify_track_uri, track_name, artist_name, album_name, 'library' as source
      from \`${projectId}.${dataset}.raw_library_tracks\`
      where spotify_track_uri is not null
      union all
      select spotify_track_uri, track_name, artist_name, album_name, 'playlist' as source
      from \`${projectId}.${dataset}.raw_playlist_tracks\`
      where spotify_track_uri is not null
      union all
      select spotify_track_uri, track_name, artist_name, album_name, 'history' as source
      from \`${projectId}.${dataset}.mart_track_play_stats\`
      where spotify_track_uri is not null
    )
    select
      spotify_track_uri,
      array_agg(track_name ignore nulls limit 1)[offset(0)] as track_name,
      array_agg(artist_name ignore nulls limit 1)[offset(0)] as artist_name,
      array_agg(album_name ignore nulls limit 1)[offset(0)] as album_name,
      countif(source = 'library') > 0 as in_library,
      countif(source = 'playlist') > 0 as in_playlist,
      countif(source = 'history') > 0 as in_history
    from unioned
    group by spotify_track_uri
  `);
}

async function getBaselines() {
  return query(`
    select
      spotify_track_uri,
      counted_plays,
      total_events,
      coalesce(ms_played, cast(round(hours_played * 3600000) as int64)) as ms_played,
      hours_played,
      active_days,
      first_played_at,
      last_played_at
    from \`${projectId}.${dataset}.mart_track_play_stats\`
    where spotify_track_uri is not null
  `);
}

async function getPlaylists() {
  return query(`
    select *
    from \`${projectId}.${dataset}.raw_playlists\`
    order by playlist_export_id
  `);
}

async function getPlaylistTracks() {
  return query(`
    select playlist_export_id, position, spotify_track_uri
    from \`${projectId}.${dataset}.raw_playlist_tracks\`
    where spotify_track_uri is not null
    order by playlist_export_id, position
  `);
}

async function getLibraryTracks() {
  return query(`
    select spotify_track_uri, row_number() over(order by lower(artist_name), lower(track_name)) as position
    from \`${projectId}.${dataset}.raw_library_tracks\`
    where spotify_track_uri is not null
  `);
}

async function ensureFolder(name, parentId = null, color = null, position = 0) {
  const folderQuery = supabase.from("folders").select("id").eq("name", name);
  const { data: existing, error: readError } = await (parentId == null
    ? folderQuery.is("parent_id", null)
    : folderQuery.eq("parent_id", parentId)
  ).maybeSingle();
  if (readError) throw readError;
  if (existing?.id) return existing.id;
  if (dryRun) return -Math.floor(Math.random() * 1000000);
  const { data, error } = await supabase
    .from("folders")
    .insert({ name, parent_id: parentId, color, position })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

async function listR2Audio() {
  if (skipR2 || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) return [];

  const endpoint =
    process.env.R2_ENDPOINT ||
    (process.env.R2_ACCOUNT_ID
      ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
      : null);
  if (!endpoint || !process.env.R2_BUCKET_NAME) return [];

  const s3 = new S3Client({
    region: "auto",
    endpoint,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });

  const objects = [];
  let token;
  do {
    const response = await s3.send(
      new ListObjectsV2Command({
        Bucket: process.env.R2_BUCKET_NAME,
        ContinuationToken: token,
        MaxKeys: 1000,
      })
    );
    objects.push(...(response.Contents || []));
    token = response.NextContinuationToken;
  } while (token);

  return objects
    .filter((object) => /\.(mp3|m4a|flac|wav|aac)$/i.test(object.Key || ""))
    .filter((object) => (object.Size || 0) > 0)
    .map((object) => ({
      key: object.Key,
      keyNorm: normalize(object.Key),
      artistNorm: normalize(object.Key?.split("/")[1] || ""),
      titleNorm: normalize((object.Key?.split("/").pop() || "").replace(/\.[^.]+$/, "")),
    }));
}

function matchAudio(tracks, audioObjects) {
  const matched = [];
  const used = new Set();

  for (const track of tracks) {
    const titleNorm = normalize(track.track_name);
    const artistNorm = normalize(track.artist_name);
    if (!titleNorm || !artistNorm) continue;

    let winner = null;
    let best = 0;
    for (const object of audioObjects) {
      if (used.has(object.key)) continue;
      const canonical = object.artistNorm === artistNorm && object.titleNorm === titleNorm;
      const artistMatches = object.artistNorm === artistNorm || object.keyNorm.includes(artistNorm);
      const titleMatches =
        object.titleNorm === titleNorm ||
        object.titleNorm.includes(titleNorm) ||
        titleNorm.includes(object.titleNorm);
      const loose = artistMatches && titleMatches && object.titleNorm.length > 5;
      const score = canonical ? 3 : loose ? 2 : 0;
      if (score > best) {
        best = score;
        winner = object;
      }
    }

    if (winner) {
      used.add(winner.key);
      matched.push({ spotify_track_uri: track.spotify_track_uri, object_key: winner.key });
    }
  }

  return matched;
}

async function replaceImportedAudio(audioObjects, audioRows) {
  if (dryRun) return;

  const objectKeys = new Set(audioObjects.map((object) => object.key));
  const desired = new Set(audioRows.map((row) => `${row.track_id}:${row.object_key}`));
  const existing = await fetchAll(
    "track_audio",
    "track_id, provider, object_key, tracks:track_id(spotify_uri)"
  );

  for (const row of existing) {
    if (row.provider !== "r2") continue;
    if (!row.object_key || !objectKeys.has(row.object_key)) continue;
    if (!row.tracks?.spotify_uri) continue;
    if (desired.has(`${row.track_id}:${row.object_key}`)) continue;

    const { error } = await supabase
      .from("track_audio")
      .delete()
      .eq("track_id", row.track_id)
      .eq("provider", "r2");
    if (error) throw new Error(`track_audio prune: ${error.message}`);
  }
}

async function main() {
  console.log(`Supabase: ${new URL(supabaseUrl).hostname.split(".")[0]}`);
  console.log(`BigQuery: ${projectId}.${dataset} (${location})`);
  if (dryRun) console.log("Dry run: no Supabase writes.");

  const [catalog, baselines, playlists, playlistTracks, libraryTracks, audioObjects] =
    await Promise.all([
      getCatalog(),
      getBaselines(),
      getPlaylists(),
      getPlaylistTracks(),
      getLibraryTracks(),
      listR2Audio(),
    ]);

  console.log(
    `source rows: ${catalog.length} tracks, ${playlists.length} playlists, ${playlistTracks.length} playlist links, ${baselines.length} baselines, ${audioObjects.length} R2 audio files`
  );

  const artistNames = [...new Set(catalog.map((row) => row.artist_name).filter(Boolean))];
  const artistRows = [
    ...new Map(
      artistNames.map((name) => {
        const slug = slugify(name);
        return [slug, { name, slug }];
      })
    ).values(),
  ];
  await upsert("artists", artistRows, { onConflict: "slug" });

  const artists = await fetchAll("artists", "id, name, slug");
  const artistIdBySlug = new Map(artists.map((artist) => [artist.slug, artist.id]));

  const trackRows = catalog
    .filter((row) => row.spotify_track_uri && row.track_name)
    .map((row) => ({
      title: row.track_name,
      artist: row.artist_name || null,
      artist_id: artistIdBySlug.get(slugify(row.artist_name)) || null,
      album: row.album_name || null,
      album_name: row.album_name || null,
      duration_ms: 0,
      mime_type: "audio/mpeg",
      spotify_uri: row.spotify_track_uri,
      spotify_id: spotifyId(row.spotify_track_uri),
    }));
  await upsert("tracks", trackRows, { onConflict: "spotify_uri" });

  const tracks = await fetchAll("tracks", "id, title, artist, spotify_uri, artist_id", (query) =>
    query.not("spotify_uri", "is", null)
  );
  const trackByUri = new Map(tracks.map((track) => [track.spotify_uri, track]));

  const trackArtists = tracks
    .filter((track) => track.artist_id)
    .map((track) => ({
      track_id: track.id,
      artist_id: track.artist_id,
      role: "primary",
      position: 0,
    }));
  await insertIgnore("track_artists", trackArtists, {
    onConflict: "track_id,artist_id,role",
  });

  const baselineRows = baselines
    .map((row) => {
      const track = trackByUri.get(row.spotify_track_uri);
      if (!track) return null;
      const ms = Number(row.ms_played || 0);
      return {
        track_id: track.id,
        historical_plays: Number(row.counted_plays || 0),
        historical_ms_played: ms,
        historical_hours_played: Number(row.hours_played || 0),
        historical_total_events: Number(row.total_events || 0),
        historical_active_days: Number(row.active_days || 0),
        first_played_at: toIso(row.first_played_at),
        last_played_at: toIso(row.last_played_at),
        source: "spotify_export",
        updated_at: new Date().toISOString(),
      };
    })
    .filter(Boolean);
  await upsert("track_play_baseline", baselineRows, { onConflict: "track_id" });

  const rootFolderId = await ensureFolder("Spotify Export", null, "#3ecf8e", 0);
  const libraryFolderId = await ensureFolder("Saved Library", rootFolderId, "#4a9eff", 1);
  const playlistRootId = await ensureFolder("Spotify Playlists", rootFolderId, "#f0a847", 2);
  const folderByYear = new Map();
  for (const playlist of playlists) {
    const year = String(toDateValue(playlist.last_modified_date) || "undated").slice(0, 4);
    if (!folderByYear.has(year)) {
      folderByYear.set(
        year,
        await ensureFolder(`${year} playlists`, playlistRootId, null, Number(year) || 9999)
      );
    }
  }

  const playlistRows = playlists.map((playlist) => {
    const modifiedDate = toDateValue(playlist.last_modified_date);
    const year = String(modifiedDate || "undated").slice(0, 4);
    return {
      name: playlist.name || `Spotify Playlist ${playlist.playlist_export_id}`,
      description: playlist.description || null,
      is_public: true,
      folder_id: folderByYear.get(year) || playlistRootId,
      spotify_export_id: playlist.playlist_export_id,
      source: "spotify_export",
      spotify_last_modified_date: modifiedDate,
      spotify_item_count: Number(playlist.item_count || 0),
    };
  });
  playlistRows.push({
    name: "Saved Library",
    description: "Tracks from Spotify YourLibrary.json",
    is_public: true,
    folder_id: libraryFolderId,
    spotify_export_id: "library-liked-songs",
    source: "spotify_library",
    spotify_last_modified_date: null,
    spotify_item_count: libraryTracks.length,
  });
  await upsert("playlists", playlistRows, { onConflict: "spotify_export_id" });

  const appPlaylists = await fetchAll(
    "playlists",
    "id, name, spotify_export_id",
    (query) => query.not("spotify_export_id", "is", null)
  );
  const playlistByExportId = new Map(
    appPlaylists.map((playlist) => [playlist.spotify_export_id, playlist.id])
  );

  const seenPlaylistTracks = new Set();
  const playlistTrackRows = [];
  for (const row of playlistTracks) {
    const playlistId = playlistByExportId.get(row.playlist_export_id);
    const trackId = trackByUri.get(row.spotify_track_uri)?.id;
    if (!playlistId || !trackId) continue;
    const key = `${playlistId}:${trackId}`;
    if (seenPlaylistTracks.has(key)) continue;
    seenPlaylistTracks.add(key);
    playlistTrackRows.push({
      playlist_id: playlistId,
      track_id: trackId,
      position: Number(row.position || 0),
    });
  }

  const libraryPlaylistId = playlistByExportId.get("library-liked-songs");
  for (const row of libraryTracks) {
    const trackId = trackByUri.get(row.spotify_track_uri)?.id;
    if (!libraryPlaylistId || !trackId) continue;
    const key = `${libraryPlaylistId}:${trackId}`;
    if (seenPlaylistTracks.has(key)) continue;
    seenPlaylistTracks.add(key);
    playlistTrackRows.push({
      playlist_id: libraryPlaylistId,
      track_id: trackId,
      position: Number(row.position || 0),
    });
  }
  await upsert("playlist_tracks", playlistTrackRows, { onConflict: "playlist_id,track_id" });

  const playsByUri = new Map(
    baselines.map((row) => [row.spotify_track_uri, Number(row.counted_plays || 0)])
  );
  const catalogByListeningWeight = catalog
    .slice()
    .sort((a, b) => (playsByUri.get(b.spotify_track_uri) || 0) - (playsByUri.get(a.spotify_track_uri) || 0));
  const audioMatches = matchAudio(catalogByListeningWeight, audioObjects);
  const audioRows = audioMatches
    .map((match) => {
      const track = trackByUri.get(match.spotify_track_uri);
      if (!track) return null;
      return {
        track_id: track.id,
        provider: "r2",
        object_key: match.object_key,
        status: "ready",
      };
    })
    .filter(Boolean);
  await replaceImportedAudio(audioObjects, audioRows);
  await upsert("track_audio", audioRows, { onConflict: "track_id,provider" });

  console.log(
    JSON.stringify(
      {
        imported: {
          artists: artistRows.length,
          tracks: trackRows.length,
          baselines: baselineRows.length,
          playlists: playlistRows.length,
          playlistTracks: playlistTrackRows.length,
          r2Matches: audioRows.length,
        },
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
