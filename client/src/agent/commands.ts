/**
 * The editor half of the AI-agent bridge.
 *
 * Every command in the server's manifest lands here and is translated into
 * timeline-store actions. Nothing in this file touches the DOM directly, so
 * an agent can drive the editor while a user keeps editing; the two share
 * the same store and therefore the same undo history.
 *
 * Keep the command list in sync with `server/src/routes/agent.ts`.
 */
import {
  DEFAULT_TEXT_CLIP,
  timelineEndSeconds,
  type AudioClip,
  type ProjectFile,
  type TextClip,
  type TimelineClip,
} from "compositions/types";
import { useTimelineStore } from "../store/timelineStore";
import { startRenderJob } from "../lib/api";
import { makeAudioClipFromAsset, makeClipFromAsset } from "../lib/utils";

export interface AgentOutcome {
  ok: boolean;
  result?: unknown;
  error?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const num = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const optNum = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

function pick<T extends object>(source: unknown, keys: ReadonlyArray<keyof T>) {
  const out: Partial<T> = {};
  if (!isRecord(source)) return out;
  for (const key of keys) {
    if (source[key as string] !== undefined) {
      (out as Record<string, unknown>)[key as string] = source[key as string];
    }
  }
  return out;
}

function normalizeTrim(value: unknown): { from: number; to: number } | null {
  if (!isRecord(value)) return null;
  const from = optNum(value.from);
  const to = optNum(value.to);
  if (from === undefined || to === undefined || to <= from) return null;
  return { from, to };
}

/** A `duration` param means "the first N seconds of the media". */
function trimFor(duration: unknown): { from: number; to: number } | undefined {
  const d = optNum(duration);
  return d && d > 0 ? { from: 0, to: d } : undefined;
}

function requireUrl(params: Record<string, unknown>): string {
  const url = str(params.url ?? params.src).trim();
  if (!url) throw new Error("`url` is required");
  if (!/^(https?:|blob:|data:|\/)/i.test(url)) {
    throw new Error("`url` must be an absolute http(s) URL or a site-relative path");
  }
  return url;
}

function assetFrom(
  params: Record<string, unknown>,
  kind: "video" | "image" | "audio",
) {
  const url = requireUrl(params);
  const name = str(params.name, url.split("/").pop() ?? kind);
  return {
    id: crypto.randomUUID(),
    name,
    url,
    kind,
    durationSec: optNum(params.duration),
  };
}

/** Execute one agent command. Errors are returned, never thrown. */
export async function executeAgentCommand(
  type: string,
  rawParams: unknown,
): Promise<AgentOutcome> {
  const params: Record<string, unknown> = isRecord(rawParams) ? rawParams : {};
  const store = useTimelineStore.getState();

  try {
    switch (type) {
      case "state.get": {
        return {
          ok: true,
          result: {
            timeline: store.timeline,
            assets: store.assets,
            selection: {
              clipId: store.selectedClipId,
              audioClipId: store.selectedAudioClipId,
              textClipId: store.selectedTextClipId,
            },
            playback: {
              isPlaying: store.isPlaying,
              currentFrame: store.currentFrame,
              playbackRate: store.playbackRate,
            },
            durationSeconds: timelineEndSeconds(store.timeline),
          },
        };
      }

      case "project.snapshot": {
        return {
          ok: true,
          result: store.exportProject(str(params.name, "agent-snapshot")),
        };
      }

      case "project.load": {
        if (!params.project) throw new Error("`project` is required");
        const outcome = store.importProject(params.project as ProjectFile);
        if (!outcome.ok) throw new Error(outcome.reason);
        return { ok: true, result: { loaded: true } };
      }

      case "project.reset": {
        store.resetTimeline();
        return { ok: true, result: { reset: true } };
      }

      case "timeline.update": {
        const patch: {
          width?: number;
          height?: number;
          fps?: number;
          backgroundColor?: string;
        } = {};
        const width = optNum(params.width);
        const height = optNum(params.height);
        const fps = optNum(params.fps);
        if (width !== undefined) patch.width = width;
        if (height !== undefined) patch.height = height;
        if (fps !== undefined) patch.fps = fps;
        if (typeof params.backgroundColor === "string") {
          patch.backgroundColor = params.backgroundColor;
        }
        if (Object.keys(patch).length === 0) {
          throw new Error("provide at least one of width/height/fps/backgroundColor");
        }
        store.updateTimelineSettings(patch);
        return { ok: true, result: useTimelineStore.getState().timeline };
      }

      case "clip.add": {
        const kind = params.kind === "image" ? "image" : "video";
        const asset = assetFrom(params, kind);
        const trim = trimFor(params.duration);
        const start = optNum(params.start);
        // Both branches are ONE store action, so an agent's clip.add is a
        // single undo step (like a UI drop) rather than add + update.
        let id: string;
        if (start === undefined) {
          const clip = makeClipFromAsset(asset);
          if (trim) clip.trim = trim;
          id = store.appendClip(clip);
        } else {
          id = store.appendClipAt(
            asset,
            Math.max(0, start),
            trim ? { trim } : undefined,
          );
        }
        store.addAssets([asset]);
        return { ok: true, result: { id } };
      }

      case "clip.update": {
        const id = str(params.id);
        if (!id) throw new Error("`id` is required");
        const patch = pick<TimelineClip>(params.patch ?? params, [
          "name",
          "start",
          "scale",
          "opacity",
          "rotation",
        ]);
        const trim = normalizeTrim(
          isRecord(params.patch) ? params.patch.trim : params.trim,
        );
        if (trim) patch.trim = trim;
        if (Object.keys(patch).length === 0) {
          throw new Error("no supported properties in `patch`");
        }
        store.updateClip(id, patch);
        return { ok: true, result: { id } };
      }

      case "clip.remove": {
        const id = str(params.id);
        if (!id) throw new Error("`id` is required");
        store.removeClip(id);
        return { ok: true, result: { id } };
      }

      case "audio.add": {
        const asset = assetFrom(params, "audio");
        const patch: Partial<AudioClip> = {};
        const trim = trimFor(params.duration);
        if (trim) patch.trim = trim;
        if (params.volume !== undefined) {
          patch.volume = Math.max(0, Math.min(2, num(params.volume, 1)));
        }
        const id = store.appendAudioClipAt(
          asset,
          Math.max(0, optNum(params.start) ?? 0),
          patch,
        );
        store.addAssets([asset]);
        return { ok: true, result: { id } };
      }

      case "audio.update": {
        const id = str(params.id);
        if (!id) throw new Error("`id` is required");
        const patch = pick<AudioClip>(params.patch ?? params, [
          "name",
          "start",
          "volume",
          "fadeIn",
          "fadeOut",
        ]);
        const trim = normalizeTrim(
          isRecord(params.patch) ? params.patch.trim : params.trim,
        );
        if (trim) patch.trim = trim;
        if (Object.keys(patch).length === 0) {
          throw new Error("no supported properties in `patch`");
        }
        store.updateAudioClip(id, patch);
        return { ok: true, result: { id } };
      }

      case "audio.remove": {
        const id = str(params.id);
        if (!id) throw new Error("`id` is required");
        store.removeAudioClip(id);
        return { ok: true, result: { id } };
      }

      case "text.add": {
        const text = str(params.text).trim();
        if (!text) throw new Error("`text` is required");
        const clip = DEFAULT_TEXT_CLIP({
          id: crypto.randomUUID(),
          name: text.slice(0, 40),
          text,
          start: Math.max(0, num(params.start, 0)),
          duration: Math.max(0.1, num(params.duration, 3)),
          x: num(params.x, 0),
          y: num(params.y, 0),
          fontSize: Math.max(8, num(params.fontSize, 64)),
          color: str(params.color, "#ffffff"),
        });
        const id = store.appendTextClip(clip);
        return { ok: true, result: { id } };
      }

      case "text.update": {
        const id = str(params.id);
        if (!id) throw new Error("`id` is required");
        const patch = pick<TextClip>(params.patch ?? params, [
          "text",
          "name",
          "start",
          "duration",
          "x",
          "y",
          "fontFamily",
          "fontSize",
          "fontWeight",
          "color",
          "textAlign",
          "backgroundOpacity",
        ]);
        if (Object.keys(patch).length === 0) {
          throw new Error("no supported properties in `patch`");
        }
        store.updateTextClip(id, patch);
        return { ok: true, result: { id } };
      }

      case "text.remove": {
        const id = str(params.id);
        if (!id) throw new Error("`id` is required");
        store.removeTextClip(id);
        return { ok: true, result: { id } };
      }

      case "playback.play": {
        store.setIsPlaying(true);
        return { ok: true, result: { isPlaying: true } };
      }

      case "playback.pause": {
        store.setIsPlaying(false);
        return { ok: true, result: { isPlaying: false } };
      }

      case "playback.seek": {
        const seconds = optNum(params.seconds);
        if (seconds === undefined) throw new Error("`seconds` is required");
        const timeline = store.timeline;
        store.beginScrub();
        store.scrubTo(Math.round(seconds * timeline.fps));
        store.endScrub();
        return {
          ok: true,
          result: { currentFrame: useTimelineStore.getState().currentFrame },
        };
      }

      case "history.undo": {
        store.undo();
        return { ok: true, result: { undone: true } };
      }

      case "history.redo": {
        store.redo();
        return { ok: true, result: { redone: true } };
      }

      case "export.start": {
        const timeline = useTimelineStore.getState().timeline;
        if (timelineEndSeconds(timeline) <= 0) {
          throw new Error("the timeline is empty — add a clip before exporting");
        }
        const jobId = await startRenderJob(timeline);
        return {
          ok: true,
          result: {
            jobId,
            poll: `/api/render/jobs/${jobId}`,
            file: `/api/render/jobs/${jobId}/file`,
          },
        };
      }

      default:
        return { ok: false, error: `Unknown command "${type}"` };
    }
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? String(err) };
  }
}
