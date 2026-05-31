import type { SupabaseClient } from "@supabase/supabase-js";

const PROVIDER_PRIORITY: Record<string, number> = {
  r2: 10,
  youtube: 20,
  apple_preview: 30,
};

export type ResolvedAudio = {
  trackId: number;
  provider: "r2" | "youtube" | "apple_preview" | "legacy";
  url: string;
  durationMs: number | null;
};

type TrackAudioRow = {
  track_id: number;
  provider: ResolvedAudio["provider"];
  url: string | null;
  object_key: string | null;
  duration_ms: number | null;
};

function r2UrlFromKey(objectKey: string | null): string | null {
  if (!objectKey) return null;
  const base = process.env.R2_PUBLIC_BASE ?? process.env.R2_PUBLIC_URL;
  if (!base) return null;
  return `${base.replace(/\/$/, "")}/${objectKey.replace(/^\//, "")}`;
}

function pickBest(rows: TrackAudioRow[]): TrackAudioRow | null {
  return [...rows].sort(
    (a, b) => (PROVIDER_PRIORITY[a.provider] ?? 999) - (PROVIDER_PRIORITY[b.provider] ?? 999)
  )[0] ?? null;
}

function toResolved(row: TrackAudioRow): ResolvedAudio | null {
  const url = row.url ?? r2UrlFromKey(row.object_key);
  if (!url) return null;

  return {
    trackId: row.track_id,
    provider: row.provider,
    url,
    durationMs: row.duration_ms ?? null,
  };
}

export async function resolveAudioBatch(
  supabase: SupabaseClient,
  trackIds: number[]
): Promise<Map<number, ResolvedAudio | null>> {
  const out = new Map<number, ResolvedAudio | null>();
  const uniqueTrackIds = Array.from(new Set(trackIds.filter((id) => Number.isFinite(id))));
  if (uniqueTrackIds.length === 0) return out;

  const { data, error } = await supabase
    .from("track_audio")
    .select("track_id, provider, url, object_key, duration_ms")
    .in("track_id", uniqueTrackIds)
    .eq("status", "ready");

  if (error) throw error;

  const byTrack = new Map<number, TrackAudioRow[]>();
  for (const row of (data ?? []) as TrackAudioRow[]) {
    const rows = byTrack.get(row.track_id) ?? [];
    rows.push(row);
    byTrack.set(row.track_id, rows);
  }

  for (const id of uniqueTrackIds) {
    const best = pickBest(byTrack.get(id) ?? []);
    out.set(id, best ? toResolved(best) : null);
  }

  return out;
}
