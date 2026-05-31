import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

interface PlaySummaryRow {
  track_id: number;
  lifetime_plays: number;
  lifetime_plays_frozen: number;
  in_app_plays: number;
  owner_in_app_plays: number;
  historical_hours_played?: number;
  owner_lifetime_plays?: number;
  owner_lifetime_hours_played?: number;
  last_played_at: string | null;
}
type SummarySelect = {
  eq(column: string, value: number): {
    maybeSingle(): Promise<{ data: PlaySummaryRow | null }>;
  };
  in(column: string, values: number[]): Promise<{ data: PlaySummaryRow[] | null }>;
  order(column: string, options: { ascending: boolean }): {
    limit(count: number): Promise<{ data: PlaySummaryRow[] | null }>;
  };
};
type SummaryClient = {
  from(table: "track_play_summary"): {
    select(columns: string): SummarySelect;
  };
};

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const summaryClient = supabase as unknown as SummaryClient;

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const trackId = url.searchParams.get("track_id");
  const artistId = url.searchParams.get("artist_id");

  if (trackId) {
    const { data: playCount } = await summaryClient
      .from("track_play_summary")
      .select(
        "track_id, lifetime_plays, lifetime_plays_frozen, in_app_plays, owner_in_app_plays, historical_hours_played, owner_lifetime_plays, owner_lifetime_hours_played, last_played_at"
      )
      .eq("track_id", parseInt(trackId))
      .maybeSingle();

    const stats = playCount as PlaySummaryRow | null;

    return NextResponse.json({
      trackId: parseInt(trackId),
      totalPlays: stats?.lifetime_plays || 0,
      hostPlays: stats?.owner_in_app_plays || 0,
      lifetimePlaysFrozen: stats?.lifetime_plays_frozen || 0,
      inAppPlays: stats?.in_app_plays || 0,
      historicalHoursPlayed: Number(stats?.historical_hours_played || 0),
      ownerLifetimePlays: stats?.owner_lifetime_plays || stats?.lifetime_plays || 0,
      ownerLifetimeHoursPlayed: Number(stats?.owner_lifetime_hours_played || 0),
      lastPlayedAt: stats?.last_played_at || null,
    });
  }

  if (artistId) {
    const { data: tracksData } = await supabase
      .from("tracks")
      .select("id")
      .eq("artist_id", parseInt(artistId));

    const tracks = tracksData as { id: number }[] | null;

    if (!tracks?.length) {
      return NextResponse.json({
        artistId: parseInt(artistId),
        totalPlays: 0,
        hostPlays: 0,
        trackCount: 0,
      });
    }

    const trackIds = tracks.map((t) => t.id);

    const { data: playCounts } = await summaryClient
      .from("track_play_summary")
      .select("lifetime_plays, owner_in_app_plays")
      .in("track_id", trackIds);

    const counts = playCounts as { lifetime_plays: number; owner_in_app_plays: number }[] || [];

    const totalPlays = counts.reduce((sum, c) => sum + (c.lifetime_plays || 0), 0);
    const hostPlays = counts.reduce((sum, c) => sum + (c.owner_in_app_plays || 0), 0);

    return NextResponse.json({
      artistId: parseInt(artistId),
      totalPlays,
      hostPlays,
      trackCount: tracks.length,
    });
  }

  const { data: topTracks } = await summaryClient
    .from("track_play_summary")
    .select(`
      track_id,
      lifetime_plays,
      owner_in_app_plays,
      historical_hours_played,
      owner_lifetime_plays,
      owner_lifetime_hours_played,
      last_played_at
    `)
    .order("lifetime_plays", { ascending: false })
    .limit(20);

  if (!topTracks?.length) {
    return NextResponse.json({ topTracks: [] });
  }

  const summaryRows = (topTracks as PlaySummaryRow[]).map((row) => ({
    track_id: row.track_id,
    total_plays: row.lifetime_plays,
    host_plays: row.owner_in_app_plays,
    last_played_at: row.last_played_at,
  }));

  const trackIds = summaryRows.map((t) => t.track_id);

  interface TrackDetail {
    id: number;
    title: string;
    cover_url: string | null;
    artists: { id: number; name: string } | null;
  }

  const { data: trackDetailsData } = await supabase
    .from("tracks")
    .select("id, title, cover_url, artists:artist_id(id, name)")
    .in("id", trackIds);

  const trackDetails = trackDetailsData as TrackDetail[] | null;

  const tracksWithStats = summaryRows.map((stat) => ({
    ...stat,
    track: trackDetails?.find((t) => t.id === stat.track_id),
  }));

  return NextResponse.json({ topTracks: tracksWithStats });
}
