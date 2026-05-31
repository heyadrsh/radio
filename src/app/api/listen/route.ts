import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";

const COUNT_THRESHOLD_MS = 30_000;
const COMPLETE_FRACTION = 0.9;

type ListenPayload = {
  trackId: number;
  channelId?: number | null;
  sessionId: string;
  source?: "r2" | "youtube" | "apple_preview" | "legacy" | "timer";
  isAudio?: boolean;
  listenedMs: number;
  durationMs?: number | null;
  ended?: boolean;
};

type ProfileRow = {
  id: number;
  is_host: boolean | null;
  is_host_listener: boolean | null;
};

type SummaryRow = {
  track_id: number;
  lifetime_plays: number;
  lifetime_plays_frozen: number;
  in_app_plays: number;
  in_app_plays_friends?: number;
  historical_plays?: number;
  historical_ms_played?: number;
  historical_hours_played?: number;
  historical_first_played_at?: string | null;
  historical_last_played_at?: string | null;
  owner_in_app_plays?: number;
  owner_in_app_ms_played?: number;
  owner_lifetime_plays?: number;
  owner_lifetime_ms_played?: number;
  owner_lifetime_hours_played?: number;
  last_played_at?: string | null;
};
type LegacyCountRow = {
  track_id: number;
  total_plays: number;
  host_plays: number;
  last_played_at: string | null;
};
type QueryError = { message: string };
type ListenEventsBuilder = {
  upsert(
    values: Record<string, unknown>,
    options: { onConflict: string }
  ): Promise<{ error: QueryError | null }>;
};
type SelectInBuilder<T> = {
  select(columns: string): {
    in(column: string, values: number[]): Promise<{ data: T[] | null; error: QueryError | null }>;
  };
};
type AnalyticsAdminClient = {
  from(table: "listen_events"): ListenEventsBuilder;
  from(table: "track_play_summary"): SelectInBuilder<SummaryRow>;
  from(table: "track_play_counts"): SelectInBuilder<LegacyCountRow>;
};

function parseTrackIds(request: NextRequest): number[] {
  const url = new URL(request.url);
  const idsParam = url.searchParams.get("trackIds") ?? url.searchParams.get("trackId");
  if (!idsParam) return [];

  return idsParam
    .split(",")
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isFinite(value));
}

async function parseBody(request: NextRequest): Promise<ListenPayload | null> {
  try {
    const text = await request.text();
    return text ? (JSON.parse(text) as ListenPayload) : null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  const body = await parseBody(request);
  if (!body || !body.trackId || !body.sessionId) {
    return NextResponse.json({ ok: false, error: "bad_payload" }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("users")
    .select("id, is_host, is_host_listener")
    .eq("auth_id", user.id)
    .maybeSingle();

  const userProfile = profile as ProfileRow | null;
  if (!userProfile) {
    return NextResponse.json({ ok: false, error: "profile_not_found" }, { status: 404 });
  }

  const listenedMs = Math.max(0, Math.floor(body.listenedMs ?? 0));
  const isAudio = body.isAudio !== false;
  const reached30s = isAudio && listenedMs >= COUNT_THRESHOLD_MS;
  const completed =
    isAudio && !!body.durationMs && listenedMs >= Math.floor(body.durationMs * COMPLETE_FRACTION);

  const admin = createAdminClient() as unknown as AnalyticsAdminClient;
  const { error } = await admin
    .from("listen_events")
    .upsert(
      {
        user_id: userProfile.id,
        is_owner: !!(userProfile.is_host || userProfile.is_host_listener),
        track_id: body.trackId,
        channel_id: body.channelId ?? null,
        session_id: body.sessionId,
        source: body.source ?? (isAudio ? "r2" : "timer"),
        is_audio: isAudio,
        listened_ms: listenedMs,
        reached_30s: reached30s,
        completed,
        updated_at: new Date().toISOString(),
        ended_at: body.ended ? new Date().toISOString() : null,
      },
      { onConflict: "user_id,track_id,session_id" }
    );

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, counted: reached30s, completed });
}

export async function GET(request: NextRequest) {
  const ids = parseTrackIds(request);
  if (ids.length === 0) {
    return NextResponse.json({ ok: false, error: "missing_track_ids" }, { status: 400 });
  }

  const admin = createAdminClient() as unknown as AnalyticsAdminClient;
  const { data, error } = await admin
    .from("track_play_summary")
    .select(
      [
        "track_id",
        "lifetime_plays",
        "lifetime_plays_frozen",
        "in_app_plays",
        "in_app_plays_friends",
        "historical_plays",
        "historical_ms_played",
        "historical_hours_played",
        "historical_first_played_at",
        "historical_last_played_at",
        "owner_in_app_plays",
        "owner_in_app_ms_played",
        "owner_lifetime_plays",
        "owner_lifetime_ms_played",
        "owner_lifetime_hours_played",
        "last_played_at",
      ].join(", ")
    )
    .in("track_id", ids);

  if (error) {
    const fallback = await admin
      .from("track_play_counts")
      .select("track_id, total_plays, host_plays, last_played_at")
      .in("track_id", ids);

    if (fallback.error) {
      return NextResponse.json({ ok: false, error: fallback.error.message }, { status: 500 });
    }

    const counts = (fallback.data ?? []).map((row) => ({
      track_id: row.track_id,
      lifetime_plays: row.total_plays ?? 0,
      lifetime_plays_frozen: 0,
      in_app_plays: row.total_plays ?? 0,
      in_app_plays_friends: Math.max((row.total_plays ?? 0) - (row.host_plays ?? 0), 0),
      historical_plays: 0,
      owner_in_app_plays: row.host_plays ?? 0,
      last_played_at: row.last_played_at ?? null,
    }));

    return NextResponse.json({ ok: true, counts });
  }

  return NextResponse.json({ ok: true, counts: (data ?? []) as SummaryRow[] });
}
