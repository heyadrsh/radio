"use client";

import { useEffect, useState } from "react";

export type PlayCounts = {
  trackId: number;
  lifetimePlays: number;
  lifetimePlaysFrozen: number;
  inAppPlays: number;
  friendPlays: number;
  historicalPlays: number;
  ownerInAppPlays: number;
  lastPlayedAt: string | null;
};

export function usePlayCounts(trackId: number | null, refreshKey = 0) {
  const [counts, setCounts] = useState<PlayCounts | null>(null);

  useEffect(() => {
    if (trackId == null) return;

    let cancelled = false;

    fetch(`/api/listen?trackId=${trackId}`)
      .then((response) => response.json())
      .then((json) => {
        if (cancelled) return;

        const row = json.ok ? json.counts?.[0] : null;
        setCounts({
          trackId,
          lifetimePlays: row?.lifetime_plays ?? 0,
          lifetimePlaysFrozen: row?.lifetime_plays_frozen ?? 0,
          inAppPlays: row?.in_app_plays ?? 0,
          friendPlays: row?.in_app_plays_friends ?? 0,
          historicalPlays: row?.historical_plays ?? 0,
          ownerInAppPlays: row?.owner_in_app_plays ?? 0,
          lastPlayedAt: row?.last_played_at ?? null,
        });
      })
      .catch(() => {
        if (!cancelled) setCounts(null);
      })

    return () => {
      cancelled = true;
    };
  }, [trackId, refreshKey]);

  return {
    counts: counts?.trackId === trackId ? counts : null,
    loading: trackId != null && counts?.trackId !== trackId,
  };
}
