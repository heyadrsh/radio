"use client";

import { useEffect, useRef } from "react";

const COUNT_THRESHOLD_MS = 30_000;
const HEARTBEAT_MS = 10_000;
const ENDPOINT = "/api/listen";

type ListenSource = "r2" | "youtube" | "apple_preview" | "legacy" | "timer";

export type ListenTrackerOptions = {
  trackId: number | null;
  channelId?: number | null;
  sessionId: string;
  mode: "audio" | "timer";
  source?: ListenSource;
  durationMs?: number | null;
  isPlaying: boolean;
  onCounted?: (trackId: number) => void;
};

export function useListenTracker(options: ListenTrackerOptions) {
  const listenedMsRef = useRef(0);
  const lastTickRef = useRef<number | null>(null);
  const countedRef = useRef(false);
  const sessionRef = useRef(options.sessionId);
  const isPlayingRef = useRef(options.isPlaying);
  const optionsRef = useRef(options);
  const flushRef = useRef<(ended: boolean) => void>(() => {});
  const wasPlayingRef = useRef(false);

  useEffect(() => {
    isPlayingRef.current = options.isPlaying;
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    listenedMsRef.current = 0;
    lastTickRef.current = null;
    countedRef.current = false;
    sessionRef.current = options.sessionId;
  }, [options.trackId, options.sessionId]);

  useEffect(() => {
    if (wasPlayingRef.current && !options.isPlaying) {
      flushRef.current(false);
      lastTickRef.current = null;
    }
    wasPlayingRef.current = options.isPlaying;
  }, [options.isPlaying]);

  useEffect(() => {
    if (options.trackId == null) return;

    const visible = () =>
      typeof document === "undefined" || document.visibilityState === "visible";

    const send = (ended: boolean) => {
      const current = optionsRef.current;
      if (current.trackId == null) return;

      const payload = JSON.stringify({
        trackId: current.trackId,
        channelId: current.channelId ?? null,
        sessionId: sessionRef.current,
        source: current.source ?? (current.mode === "timer" ? "timer" : "r2"),
        isAudio: current.mode === "audio",
        listenedMs: Math.round(listenedMsRef.current),
        durationMs: current.durationMs ?? null,
        ended,
      });

      if (typeof navigator !== "undefined" && navigator.sendBeacon) {
        navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: "text/plain" }));
        return;
      }

      fetch(ENDPOINT, { method: "POST", body: payload, keepalive: true }).catch(() => {});
    };

    flushRef.current = send;

    const tick = () => {
      const now = performance.now();
      const current = optionsRef.current;

      if (isPlayingRef.current && visible()) {
        if (lastTickRef.current != null) {
          listenedMsRef.current += now - lastTickRef.current;
        }
        lastTickRef.current = now;

        if (
          !countedRef.current &&
          current.mode === "audio" &&
          listenedMsRef.current >= COUNT_THRESHOLD_MS
        ) {
          countedRef.current = true;
          send(false);
          current.onCounted?.(current.trackId!);
        }
      } else {
        lastTickRef.current = null;
      }
    };

    const tickTimer = window.setInterval(tick, 1000);
    const heartbeat = window.setInterval(() => send(false), HEARTBEAT_MS);
    const onVisibility = () => {
      if (!visible()) lastTickRef.current = null;
    };
    const onPageHide = () => send(true);

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      send(true);
    };
  }, [options.trackId, options.sessionId]);
}
