import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import { Play, Pause, SkipBack, Repeat, Maximize2 } from "lucide-react";
import { Tooltip } from "./Tooltip";
import { useTimelineStore } from "../store/timelineStore";
import { formatTimecode } from "../lib/utils";
import { MainComposition } from "compositions/compositions/MainComposition";
import { timelineEndSeconds } from "compositions/types";
import type { TimelineState } from "compositions/types";

export const Preview: React.FC = () => {
  const timeline = useTimelineStore((s) => s.timeline);
  const selectedClipId = useTimelineStore((s) => s.selectedClipId);
  const isPlaying = useTimelineStore((s) => s.isPlaying);
  const setIsPlaying = useTimelineStore((s) => s.setIsPlaying);
  const setCurrentFrame = useTimelineStore((s) => s.setCurrentFrame);
  const currentFrame = useTimelineStore((s) => s.currentFrame);
  const playbackRate = useTimelineStore((s) => s.playbackRate);
  const setPlaybackRate = useTimelineStore((s) => s.setPlaybackRate);
  // _scrubEpoch is the dedicated signal for "user-driven frame write";
  // playback frameupdate events never bump it, so we can use it to
  // disambiguate scrub from playback WITHOUT gating on isScrubbing
  // (which React 18 may batch to false before this effect sees it).
  const scrubEpoch = useTimelineStore((s) => s._scrubEpoch);

  const playerRef = useRef<PlayerRef>(null);
  const [loop, setLoop] = useState(false);

  // Shared duration math (never a spread — timelines can hold thousands of
  // clips and `Math.max(...clips)` would blow the argument limit).
  const totalSeconds = Math.max(1, timelineEndSeconds(timeline));
  const durationInFrames = Math.round(totalSeconds * timeline.fps);

  // The frameupdate listener is registered once; these refs keep it reading
  // current values without re-subscribing on every timeline edit.
  const loopRef = useRef(loop);
  const durationRef = useRef(durationInFrames);
  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);
  useEffect(() => {
    durationRef.current = durationInFrames;
  }, [durationInFrames]);

  /** Seek both the player AND the store so the timecode chip stays truthful. */
  const seekToSeconds = useCallback((seconds: number) => {
    const state = useTimelineStore.getState();
    state.beginScrub();
    state.scrubTo(Math.round(seconds * state.timeline.fps));
    state.endScrub();
  }, []);

  const inputProps = useMemo(() => ({ timeline }), [timeline]);

  // Two-way play state sync via the player ref. We don't rely on @remotion/
  // player's onPlay prop because the player type definition in the installed
  // version doesn't expose it - we drive play/pause from the toolbar buttons
  // and then poll the player for isPlaying() on every state change.
  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    if (isPlaying && !p.isPlaying()) p.play();
    if (!isPlaying && p.isPlaying()) p.pause();
  }, [isPlaying]);

  // When the SELECTION changes, jump the playhead to that clip's first frame.
  // Deliberately keyed on the id alone: depending on `timeline.clips` made
  // every property slider drag yank the playhead back to the clip start.
  // Both the player and the store are moved so the timecode chip agrees.
  useEffect(() => {
    if (!selectedClipId) return;
    const clip = useTimelineStore
      .getState()
      .timeline.clips.find((c) => c.id === selectedClipId);
    if (clip) seekToSeconds(clip.start);
  }, [selectedClipId, seekToSeconds]);

  // Mirror scrub-driven frame writes back into the player.
  // @remotion/player v4 only fires `frameupdate` while actually
  // playing, so the player itself never bumps `_scrubEpoch`. The
  // epoch counter therefore perfectly separates "user wants the
  // playhead here" from "the playback engine moved the playhead".
  // We deliberately do NOT gate on `isScrubbing`: keyboard-scrub
  // fires beginScrub/scrubTo/endScrub in the same React 18 batch,
  // and by commit time isScrubbing is already false. Watching
  // _scrubEpoch alone closes both pointer-scrub and keyboard-scrub.
  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    p.seekTo(useTimelineStore.getState().currentFrame);
  }, [scrubEpoch]);

  // Sync the user's chosen playback rate into the Remotion player.
  // @remotion/player v4 has no `playbackRate` PROP -- it's an
  // imperative method on the PlayerRef. Calling setPlaybackRate at
  // runtime preserves the current frame + play/pause state without
  // remounting and works whether the player is currently playing or
  // paused.
  //
  // TS-casting workaround: the v4 PlayerRef d.ts doesn't declare
  // setPlaybackRate even though the runtime exposes it. We widen the
  // type locally to the shape we actually use, so we still get type
  // checking for the rest of PlayerRef and just trust this one method.
  useEffect(() => {
    const p = playerRef.current as unknown as {
      setPlaybackRate?: (rate: number) => void;
    } | null;
    if (!p?.setPlaybackRate) return;
    // getState so closure drift never sends a stale value
    p.setPlaybackRate(useTimelineStore.getState().playbackRate);
  }, [playbackRate]);

  // Mirror the player's playback position into the store while it plays.
  // @remotion/player 4.x exposes the playhead as a "frameupdate" event on
  // the ref; this is the canonical way to keep our store-driven timecode
  // chip and playhead logic in sync without polling.
  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ frame: number }>).detail;
      if (!detail || typeof detail.frame !== "number") return;
      setCurrentFrame(detail.frame);
      // End of timeline: loop back, or stop and reflect the real player state
      // in the store (previously the play button kept showing "pause" after
      // playback ran off the end).
      if (detail.frame >= durationRef.current - 1) {
        if (loopRef.current) {
          playerRef.current?.seekTo(0);
          useTimelineStore.getState().setCurrentFrame(0);
        } else {
          setIsPlaying(false);
        }
      }
    };
    // @remotion/player's PlayerRef addEventListener accepts a CallbackListener
    // (a typed dispatch on the event name), not a vanilla EventListener. Cast
    // through unknown once at registration time.
    p.addEventListener?.("frameupdate", handler as unknown as (e: unknown) => void);
    return () => {
      p.removeEventListener?.("frameupdate", handler as unknown as (e: unknown) => void);
    };
  }, [setCurrentFrame, setIsPlaying]);

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl bg-ink-800 ring-1 ring-white/5">
      <div className="flex items-center justify-between gap-2 border-b border-white/5 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Maximize2 className="h-4 w-4 shrink-0 text-indigo-300" />
          <span className="whitespace-nowrap">Live Preview</span>
          <span className="hidden whitespace-nowrap font-mono text-xs text-zinc-400 sm:inline">
            {timeline.width}×{timeline.height} • {timeline.fps} fps
          </span>
          <span className="hidden whitespace-nowrap font-mono text-[10px] text-zinc-500 lg:inline">
            ({timeline.clips.length} video • {timeline.audioClips.length} audio • {timeline.textClips.length} text)
          </span>
        </div>
        <Tooltip content={`Current playhead position HH:MM:SS:FF at ${timeline.fps} fps.`}>
          <div
            aria-label="Current timecode"
            className="shrink-0 rounded-md bg-ink-700/70 px-2.5 py-1 font-mono text-xs tabular-nums text-cyan-200 ring-1 ring-cyan-400/20 shadow-inner-border"
          >
            {formatTimecode(currentFrame / timeline.fps, timeline.fps)}
          </div>
        </Tooltip>
      </div>

      <div
        className="relative flex-1 overflow-auto p-4"
        style={{
          background:
            "repeating-conic-gradient(#11141b 0% 25%, #0b0d12 0% 50%) 0 0 / 24px 24px",
        }}
      >
        <div
          className="mx-auto overflow-hidden rounded-lg bg-black shadow-2xl ring-1 ring-white/10"
          style={{
            aspectRatio: `${timeline.width} / ${timeline.height}`,
            maxHeight: "100%",
            width: "min(100%, calc((100vh - 320px) * 1.778))",
          }}
        >
          <Player
            ref={playerRef}
            component={MainComposition as React.FC<{ timeline: TimelineState }>}
            inputProps={inputProps}
            durationInFrames={Math.max(durationInFrames, timeline.fps)}
            fps={timeline.fps}
            compositionWidth={timeline.width}
            compositionHeight={timeline.height}
            style={{
              width: "100%",
              height: "100%",
              backgroundColor: timeline.backgroundColor,
            }}
            controls={false}
            showVolumeControls={false}
            clickToPlay={false}
          />
        </div>
      </div>

      <div className="flex items-center justify-center gap-2 border-t border-white/5 bg-ink-700/60 py-2">
        <Tooltip content="Jump back to the start of the timeline.">
          <button
            onClick={() => {
              playerRef.current?.seekTo(0);
              seekToSeconds(0);
            }}
            aria-label="Jump to start"
            className="rounded-md p-2 text-zinc-200 transition-smooth hover:bg-white/10"
          >
            <SkipBack className="h-4 w-4" />
          </button>
        </Tooltip>
        <Tooltip
          content={
            isPlaying
              ? "Pause the preview (Space)."
              : "Play the preview (Space)."
          }
        >
          <button
            onClick={() => setIsPlaying(!isPlaying)}
            aria-label={isPlaying ? "Pause preview" : "Play preview"}
            className="rounded-md bg-indigo-500 p-2 text-white transition-smooth hover:bg-indigo-400"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </button>
        </Tooltip>
        {/* Playback-speed pill group. @remotion/player v4 has no
            playbackRate PROP; we drive setPlaybackRate via the effect
            above. Audio follows Remotion's default behaviour: <1x
            plays slower (and lower-pitched); >1x plays faster (and
            higher-pitched). No pitch correction in V1. */}
        <Tooltip content="Playback speed. <1× plays slow-motion (audio pitches down). >1× plays quickly (audio pitches up). Persisted across reloads.">
          <div
            role="group"
            aria-label="Playback speed"
            className="ml-1 inline-flex items-center rounded-md bg-ink-700/60 p-0.5 ring-1 ring-white/10"
          >
            {([0.5, 1, 2] as const).map((rate) => {
              const active = playbackRate === rate;
              return (
                <button
                  key={rate}
                  onClick={() => setPlaybackRate(rate)}
                  aria-pressed={active}
                  className={
                    "rounded px-2 py-1 font-mono text-[10px] outline-none transition-smooth duration-250 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-indigo-400/70 " +
                    (active
                      ? "bg-indigo-500 text-white shadow-inner-border"
                      : "text-zinc-400 hover:bg-white/5 hover:text-zinc-100")
                  }
                  data-testid={`speed-${rate}`}
                >
                  {rate}×
                </button>
              );
            })}
          </div>
        </Tooltip>
        <Tooltip
          content={
            loop
              ? "Looping is on: playback restarts automatically at the end. Click to turn it off."
              : "Loop playback: restart automatically when the preview reaches the end."
          }
        >
          <button
            onClick={() => setLoop((v) => !v)}
            aria-pressed={loop}
            aria-label="Toggle loop playback"
            className={
              "rounded-md p-2 transition-smooth " +
              (loop
                ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40 hover:bg-emerald-500/30"
                : "text-zinc-200 hover:bg-white/10")
            }
          >
            <Repeat className="h-4 w-4" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
};
