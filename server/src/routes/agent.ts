/**
 * Local AI-agent bridge.
 *
 * The editor keeps a long-lived Server-Sent Events connection to this router.
 * An external agent (an LLM tool loop, a script, an MCP server, ...) posts a
 * command here; the command is pushed down the SSE stream, executed by the
 * editor against its timeline store, and the result is returned to the
 * caller's HTTP request.
 *
 *   GET  /api/agent/events      (SSE, editor only, token required)
 *   POST /api/agent/commands    (agent -> editor, token required)
 *   POST /api/agent/results     (editor -> server, token required)
 *   GET  /api/agent/status      (public, no secrets)
 *   GET  /api/agent/manifest    (public, machine-readable command list)
 *
 * Security model: every mutating route needs the bearer token that lives in
 * the server settings file. The endpoint binds to the same host as the rest
 * of the API (127.0.0.1 by default), so by default nothing outside this
 * machine can reach it. Destructive commands additionally require the
 * `allowDestructive` switch.
 */
import crypto from "crypto";
import { Router } from "express";
import type express from "express";
import type { SettingsStore } from "../lib/appSettings";

export interface AgentCommandSpec {
  type: string;
  summary: string;
  params: Record<string, string>;
  /** Deletes or replaces existing work; gated by allowDestructive. */
  destructive: boolean;
}

/** The contract the editor implements. Keep in sync with client/src/agent. */
export const AGENT_COMMANDS: AgentCommandSpec[] = [
  {
    type: "state.get",
    summary: "Read the current timeline, media assets and playback state.",
    params: {},
    destructive: false,
  },
  {
    type: "project.load",
    summary: "Replace the whole project with a ProjectFile payload.",
    params: { project: "ProjectFile (version/kind/name/timeline)" },
    destructive: true,
  },
  {
    type: "project.reset",
    summary: "Clear all clips and start a blank timeline.",
    params: {},
    destructive: true,
  },
  {
    type: "project.snapshot",
    summary: "Return the project as a JSON ProjectFile (does not write a file).",
    params: { name: "string (optional)" },
    destructive: false,
  },
  {
    type: "timeline.update",
    summary: "Update canvas settings (width, height, fps, backgroundColor).",
    params: {
      width: "number (optional)",
      height: "number (optional)",
      fps: "number (optional)",
      backgroundColor: "CSS color (optional)",
    },
    destructive: false,
  },
  {
    type: "clip.add",
    summary: "Add a video or image clip from a URL already uploaded or public.",
    params: {
      url: "string (required)",
      name: "string (optional)",
      kind: "\"video\" | \"image\" (optional, default video)",
      start: "seconds (optional, default: end of timeline)",
      duration: "seconds (optional, default 5)",
    },
    destructive: false,
  },
  {
    type: "clip.update",
    summary: "Patch properties on a video/image clip by id.",
    params: {
      id: "string (required)",
      patch: "Partial<TimelineClip> (start, trim, scale, opacity, rotation, entrance, transitionIn/Out)",
    },
    destructive: false,
  },
  {
    type: "clip.remove",
    summary: "Remove a video/image clip by id.",
    params: { id: "string (required)" },
    destructive: true,
  },
  {
    type: "audio.add",
    summary: "Add an audio clip from a URL.",
    params: {
      url: "string (required)",
      name: "string (optional)",
      start: "seconds (optional)",
      duration: "seconds (optional, default 5)",
      volume: "0-2 (optional)",
    },
    destructive: false,
  },
  {
    type: "audio.update",
    summary: "Patch an audio clip by id (start, trim, volume, fadeIn, fadeOut).",
    params: { id: "string (required)", patch: "Partial<AudioClip>" },
    destructive: false,
  },
  {
    type: "audio.remove",
    summary: "Remove an audio clip by id.",
    params: { id: "string (required)" },
    destructive: true,
  },
  {
    type: "text.add",
    summary: "Add a text overlay.",
    params: {
      text: "string (required)",
      start: "seconds (optional)",
      duration: "seconds (optional, default 3)",
      x: "number (optional)",
      y: "number (optional)",
      fontSize: "number (optional)",
      color: "CSS color (optional)",
    },
    destructive: false,
  },
  {
    type: "text.update",
    summary: "Patch a text clip by id (text, style, position, timing).",
    params: { id: "string (required)", patch: "Partial<TextClip>" },
    destructive: false,
  },
  {
    type: "text.remove",
    summary: "Remove a text clip by id.",
    params: { id: "string (required)" },
    destructive: true,
  },
  {
    type: "playback.play",
    summary: "Start preview playback.",
    params: {},
    destructive: false,
  },
  {
    type: "playback.pause",
    summary: "Pause preview playback.",
    params: {},
    destructive: false,
  },
  {
    type: "playback.seek",
    summary: "Move the playhead to a given second.",
    params: { seconds: "number (required)" },
    destructive: false,
  },
  {
    type: "history.undo",
    summary: "Undo the last edit.",
    params: {},
    destructive: false,
  },
  {
    type: "history.redo",
    summary: "Redo the last undone edit.",
    params: {},
    destructive: false,
  },
  {
    type: "export.start",
    summary:
      "Start a server-side MP4 render of the current timeline; returns jobId. Poll /api/render/jobs/:id.",
    params: {},
    destructive: false,
  },
];

const COMMAND_TYPES = new Map(AGENT_COMMANDS.map((c) => [c.type, c]));

interface SseClient {
  id: string;
  res: express.Response;
  connectedAt: number;
}

interface CommandOutcome {
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
  /** The editor did not answer before the deadline. */
  timedOut?: boolean;
}

interface PendingCommand {
  resolve: (value: CommandOutcome) => void;
  timer: NodeJS.Timeout;
  startedAt: number;
}

/** Max time a POST /commands waits for the editor to answer. */
const COMMAND_TIMEOUT_MS = 30_000;
const MAX_BODY_TIMEOUT_MS = 120_000;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function readToken(req: express.Request): string {
  const header = req.get("authorization") ?? "";
  if (header.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  const alt = req.get("x-agent-token");
  if (alt) return alt.trim();
  const query = req.query.token;
  return typeof query === "string" ? query : "";
}

export function agentRouter(options: { store: SettingsStore }) {
  const { store } = options;
  const router = Router();
  const clients = new Map<string, SseClient>();
  const pending = new Map<string, PendingCommand>();

  function auth(req: express.Request, res: express.Response): boolean {
    const agent = store.get().agent;
    if (!agent.enabled) {
      res.status(403).json({
        error:
          "The AI agent bridge is disabled. Enable it in Settings → AI agent.",
      });
      return false;
    }
    const token = readToken(req);
    if (!token || !safeEqual(token, agent.token)) {
      res.status(401).json({ error: "Invalid or missing agent token." });
      return false;
    }
    return true;
  }

  /** A session is only counted/broadcast to while its response is writable. */
  function isAlive(client: SseClient): boolean {
    return !client.res.writableEnded && !client.res.destroyed;
  }

  function liveClients(): SseClient[] {
    return Array.from(clients.values()).filter(isAlive);
  }

  function dropClient(id: string) {
    clients.delete(id);
  }

  function broadcast(command: {
    id: string;
    type: string;
    params: Record<string, unknown>;
  }) {
    const frame = `event: command\ndata: ${JSON.stringify(command)}\n\n`;
    for (const client of clients.values()) {
      if (!isAlive(client)) {
        dropClient(client.id);
        continue;
      }
      try {
        client.res.write(frame);
      } catch {
        dropClient(client.id);
      }
    }
  }

  // ---- SSE stream for the editor ----------------------------------------
  router.get("/events", (req, res) => {
    if (!auth(req, res)) return;
    const id = crypto.randomBytes(8).toString("hex");
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Tell nginx-style proxies not to buffer the stream.
      "X-Accel-Buffering": "no",
    });
    res.write(
      `event: ready\ndata: ${JSON.stringify({
        sessionId: id,
        pendingCommands: pending.size,
      })}\n\n`,
    );
    // writeHead() alone only queues headers; flush so the editor's
    // EventSource opens immediately instead of waiting for the first heartbeat.
    res.flushHeaders();

    const client: SseClient = { id, res, connectedAt: Date.now() };
    clients.set(id, client);

    const heartbeat = setInterval(() => {
      // A proxy can keep an upstream socket open after the browser tab goes
      // away, so "did the request close?" is not enough. Probe writeability
      // on every heartbeat and drop sessions that are no longer usable.
      if (!isAlive(client)) {
        dropClient(id);
        clearInterval(heartbeat);
        return;
      }
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        dropClient(id);
        clearInterval(heartbeat);
      }
    }, 15_000);
    heartbeat.unref();

    const cleanup = () => {
      clearInterval(heartbeat);
      dropClient(id);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  });

  // ---- Editor answers ---------------------------------------------------
  router.post("/results", (req, res) => {
    if (!auth(req, res)) return;
    const { id, ok, result, error } = (req.body ?? {}) as {
      id?: string;
      ok?: boolean;
      result?: unknown;
      error?: string;
    };
    if (!id) return res.status(400).json({ error: "id is required" });
    const entry = pending.get(id);
    if (!entry) {
      return res.status(404).json({ error: "unknown or expired command id" });
    }
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.resolve({
      ok: Boolean(ok),
      result,
      error: ok ? undefined : error ?? "command failed",
      durationMs: Date.now() - entry.startedAt,
    });
    return res.json({ ok: true });
  });

  // ---- Agent -> editor --------------------------------------------------
  router.post("/commands", async (req, res) => {
    if (!auth(req, res)) return;
    const body = (req.body ?? {}) as {
      type?: string;
      params?: Record<string, unknown>;
      timeoutMs?: number;
    };
    const type = (body.type ?? "").toString();
    const params = body.params ?? {};
    const spec = COMMAND_TYPES.get(type);
    if (!spec) {
      return res.status(400).json({
        error: `Unknown command "${type}". See GET /api/agent/manifest.`,
      });
    }
    if (spec.destructive && !store.get().agent.allowDestructive) {
      return res.status(403).json({
        error: `Command "${type}" is destructive. Enable "Allow destructive commands" in Settings → AI agent.`,
      });
    }
    if (liveClients().length === 0) {
      return res.status(503).json({
        error:
          "No editor is connected. Open the app with the agent bridge enabled, then retry.",
      });
    }

    const id = crypto.randomBytes(10).toString("hex");
    const timeoutMs = Math.min(
      MAX_BODY_TIMEOUT_MS,
      Math.max(1_000, Number(body.timeoutMs) || COMMAND_TIMEOUT_MS),
    );

    const answer = new Promise<CommandOutcome>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({
          ok: false,
          error: `Timed out after ${timeoutMs}ms waiting for the editor.`,
          durationMs: timeoutMs,
          timedOut: true,
        });
      }, timeoutMs);
      timer.unref();
      pending.set(id, { resolve, timer, startedAt: Date.now() });
    });

    broadcast({ id, type, params });
    const outcome = await answer;
    return res
      .status(outcome.ok ? 200 : outcome.timedOut ? 504 : 400)
      .json({ id, type, ...outcome });
  });

  // ---- Introspection ----------------------------------------------------
  router.get("/status", (_req, res) => {
    const agent = store.get().agent;
    const live = liveClients();
    res.json({
      enabled: agent.enabled,
      allowDestructive: agent.allowDestructive,
      connectedEditors: live.length,
      pendingCommands: pending.size,
      editorSessions: live.map((c) => ({
        id: c.id,
        connectedAt: new Date(c.connectedAt).toISOString(),
      })),
    });
  });

  router.get("/manifest", (_req, res) => {
    res.json({
      name: "remotion-editor-agent-bridge",
      version: 1,
      transport: "sse + http",
      auth: "Authorization: Bearer <token> (Settings → AI agent)",
      endpoints: {
        stream: "GET /api/agent/events (the editor connects here)",
        command: "POST /api/agent/commands { type, params?, timeoutMs? }",
        status: "GET /api/agent/status",
        manifest: "GET /api/agent/manifest",
        renderPoll: "GET /api/render/jobs/:id",
      },
      commands: AGENT_COMMANDS,
    });
  });

  return router;
}
