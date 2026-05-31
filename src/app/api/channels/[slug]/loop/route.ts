import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { db } from "@/lib/supabase/queries";
import { DEFAULT_TRACK_DURATION_MS } from "@/lib/constants";
import { resolveAudioBatch, type ResolvedAudio } from "@/lib/audio/resolve";

type RouteParams = { params: Promise<{ slug: string }> };
type LoopTrackRow = {
  id: number;
  title: string;
  duration_ms: number | null;
  file_url: string | null;
  cover_url: string | null;
  artists: { name: string | null } | null;
};
type PlaylistTrackRow = {
  position: number;
  tracks: LoopTrackRow | null;
};

// Minimal, audio-optional "what's on loop" view for listeners.
// The loop is the channel's source playlist (all tracks) or its single current track.
// Current + next are computed from elapsed time over the loop's cumulative durations
// (default when unknown) — repeat-all, computed on read, no background job.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const { slug } = await params;
  const supabase = await createClient();

  const { data: channel } = await db.channels.getBySlug(supabase, slug);
  if (!channel) {
    return NextResponse.json({ error: "Channel not found" }, { status: 404 });
  }

  // A private channel is readable only by the host or a member; otherwise it 404s
  // (looks non-existent to friends) rather than leaking its loop.
  if (!channel.is_public) {
    const { data: { user } } = await supabase.auth.getUser();
    let allowed = false;
    if (user) {
      allowed = await db.users.isHost(supabase, user.id);
      if (!allowed) {
        const { data: membership } = await supabase
          .from("channel_members")
          .select("id")
          .eq("channel_id", channel.id)
          .eq("user_id", user.id)
          .maybeSingle();
        allowed = !!membership;
      }
    }
    if (!allowed) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }
  }

  const state = channel.channel_state;

  let loopTracks: LoopTrackRow[] = [];
  if (state?.source_type === "playlist" && state?.source_id) {
    const { data: playlist } = await db.playlists.get(supabase, state.source_id);
    loopTracks = ((playlist?.playlist_tracks || []) as PlaylistTrackRow[])
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((pt) => pt.tracks)
      .filter((track): track is LoopTrackRow => Boolean(track));
  } else if (state?.current_track) {
    loopTracks = [state.current_track as LoopTrackRow];
  }

  // Hidden ("−") tracks are skipped: they drop out of the rotation entirely.
  const skipped = new Set<number>((state?.skipped_track_ids as number[]) || []);
  const effective = loopTracks.filter((t) => t && !skipped.has(t.id));

  const loopCount = effective.length;
  let currentIdx = 0;
  let positionMs = 0;

  if (loopCount > 0 && state?.is_playing && state?.playback_started_at) {
    const durations = effective.map((t) => t?.duration_ms || DEFAULT_TRACK_DURATION_MS);
    const total = durations.reduce((a, b) => a + b, 0);
    const elapsed = Date.now() - new Date(state.playback_started_at).getTime();
    if (total > 0) {
      let loopPos = ((elapsed % total) + total) % total;
      for (let i = 0; i < loopCount; i++) {
        if (loopPos < durations[i]) {
          currentIdx = i;
          positionMs = loopPos;
          break;
        }
        loopPos -= durations[i];
      }
    }
  }

  const trackIds = effective.map((track) => track.id).filter(Boolean);
  let audioByTrack = new Map<number, ResolvedAudio | null>();
  try {
    audioByTrack = await resolveAudioBatch(supabase, trackIds);
  } catch (error) {
    console.error("Failed to resolve track audio:", error);
  }

  const current = effective[currentIdx] || null;
  const next = loopCount > 0 ? effective[(currentIdx + 1) % loopCount] : null;
  const artistOf = (t: LoopTrackRow): string | null => t.artists?.name ?? null;
  const trackCard = (t: LoopTrackRow | null) => {
    if (!t) return null;

    const resolved = audioByTrack.get(t.id) ?? null;
    const legacyUrl = t.file_url ?? null;

    return {
      id: t.id,
      title: t.title,
      artist: artistOf(t),
      file_url: resolved?.url ?? legacyUrl,
      audio_provider: resolved?.provider ?? (legacyUrl ? "legacy" : "timer"),
      cover_url: t.cover_url ?? null,
      duration_ms: resolved?.durationMs ?? (t.duration_ms || DEFAULT_TRACK_DURATION_MS),
    };
  };

  return NextResponse.json({
    channel: {
      id: channel.id,
      name: channel.name,
      slug: channel.slug,
      updated_at: state?.updated_at ?? channel.updated_at,
    },
    is_playing: !!state?.is_playing,
    loop_count: loopCount,
    current_index: currentIdx,
    current_position_ms: positionMs,
    // current_track is exposed for optional audio playback; the listener UI decides
    // what (if anything) to display about it.
    current_track: trackCard(current),
    next_track: next ? { id: next.id, title: next.title, artist: artistOf(next) } : null,
    // Effective ordered loop WITH audio fields — lets the listener play through the
    // whole loop locally (advance on `ended`) instead of going silent between songs.
    tracks: effective.map(trackCard).filter(Boolean),
    // Full ordered loop (including hidden) with flags — powers the host's queue toggles.
    loop: loopTracks.map((t) => ({
      id: t.id,
      title: t.title,
      skipped: skipped.has(t.id),
      is_current: !!current && t.id === current.id,
    })),
  });
}
