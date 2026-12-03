# AI agent bridge

The editor can expose itself to a local AI agent (an LLM tool loop, a script,
an MCP server, a CI job) so the agent can read the project, build a timeline,
adjust properties and start an export — without touching the UI.

The bridge is off by default. Nothing is reachable until you enable it in
**Settings → AI agent** and save.

---

## How it works

```
 agent / LLM tool loop                     server                        editor (browser)
        │                                    │                                  │
        │  POST /api/agent/commands           │                                  │
        ├───────────────────────────────────▶│  event: command (SSE)            │
        │                                    ├─────────────────────────────────▶│
        │                                    │                                  │  execute against
        │                                    │                                  │  the timeline store
        │                                    │  POST /api/agent/results         │
        │                                    │◀─────────────────────────────────┤
        │  200 { ok, result, durationMs }     │                                  │
        │◀───────────────────────────────────┤                                  │
```

- Transport: **Server-Sent Events** for server → editor, plain HTTP for
  editor → server and agent → server.
- The agent's HTTP request stays open until the editor answers (default 30 s,
  `timeoutMs` configurable up to 120 s).
- The editor executes commands against the same Zustand store the UI uses, so
  agent edits are undoable with Ctrl+Z and appear instantly in the preview.

---

## Enabling it

1. **Settings → AI agent**.
2. Turn on **Allow agents to connect**.
3. Optionally turn on **Allow destructive commands** (delete/replace).
4. **Save changes** — the editor reconnects to `/api/agent/events`.
5. Copy the **Agent token** (or the whole brief) and hand it to your agent.

The status box shows whether this editor is connected and how many editor
sessions the server sees.

---

## Endpoints

| Method & path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/agent/events?token=…` | token | SSE stream. The editor connects here; agents do not. |
| `POST /api/agent/commands` | `Authorization: Bearer <token>` | Send a command, wait for the result. |
| `POST /api/agent/results` | token | Editor posts command results here (internal). |
| `GET /api/agent/status` | none | `{ enabled, allowDestructive, connectedEditors, pendingCommands }` |
| `GET /api/agent/manifest` | none | Machine-readable command list + endpoint map. |

The token may be sent as `Authorization: Bearer <token>`, as an
`x-agent-token` header, or as `?token=` (the editor uses the query form
because `EventSource` cannot set headers).

### Response codes

| Code | Meaning |
| --- | --- |
| `200` | The editor executed the command (`ok: true`). |
| `400` | Unknown command, invalid params, or the editor reported a failure. |
| `401` | Missing / wrong token. |
| `403` | Bridge disabled, or a destructive command while `allowDestructive` is off. |
| `503` | No editor is connected — open the app first. |
| `504` | The editor did not answer within the timeout. |

---

## Commands

All commands take `{ "type": string, "params": object }`. The editor returns
`{ id, type, ok, result?, error?, durationMs }`.

| Command | Params | Destructive | Notes |
| --- | --- | --- | --- |
| `state.get` | — | no | Timeline, media assets, selection, playback state, duration. |
| `project.snapshot` | `name?` | no | Returns a `ProjectFile` JSON (does not write a file). |
| `project.load` | `project` | **yes** | Replaces the whole project; same validation as the UI's Load. |
| `project.reset` | — | **yes** | Clears all clips, undoable. |
| `timeline.update` | `width?`, `height?`, `fps?`, `backgroundColor?` | no | Canvas changes; clamped (`fps` 1–120, width 16–7680, height 16–4320). |
| `clip.add` | `url`, `name?`, `kind?`, `start?`, `duration?` | no | `kind`: `video` (default) or `image`. No `start` = append at the end. |
| `clip.update` | `id`, `patch` | no | `patch`: `start`, `trim{from,to}`, `scale`, `opacity`, `rotation`, `name`. |
| `clip.remove` | `id` | **yes** | |
| `audio.add` | `url`, `name?`, `start?`, `duration?`, `volume?` | no | `volume` 0–2, default 1. |
| `audio.update` | `id`, `patch` | no | `start`, `trim`, `volume`, `fadeIn`, `fadeOut`, `name`. |
| `audio.remove` | `id` | **yes** | |
| `text.add` | `text`, `start?`, `duration?`, `x?`, `y?`, `fontSize?`, `color?` | no | Default 3 s at the canvas center. |
| `text.update` | `id`, `patch` | no | `text`, `start`, `duration`, `x`, `y`, `fontFamily`, `fontSize`, `fontWeight`, `color`, `textAlign`, `backgroundOpacity`. |
| `text.remove` | `id` | **yes** | |
| `playback.play` | — | no | |
| `playback.pause` | — | no | |
| `playback.seek` | `seconds` | no | Also updates the timecode chip. |
| `history.undo` | — | no | Same stack as Ctrl+Z. |
| `history.redo` | — | no | |
| `export.start` | — | no | Starts a background render; returns `jobId`, `poll`, `file`. |

Timeline ids come back from the `*.add` commands and from `state.get`.

---

## Examples

### Read the project

```bash
curl -s http://127.0.0.1:3001/api/agent/commands \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"state.get"}'
```

### Build a short sequence

```bash
post() {
  curl -s http://127.0.0.1:3001/api/agent/commands \
    -H "Authorization: Bearer $AGENT_TOKEN" \
    -H "Content-Type: application/json" \
    -d "$1"
}

post '{"type":"timeline.update","params":{"width":1080,"height":1920}}'
post '{"type":"clip.add","params":{"url":"http://localhost:3001/uploads/abc.mp4","kind":"video","duration":4}}'
post '{"type":"text.add","params":{"text":"Built by an agent","start":0,"duration":3,"y":200}}'
post '{"type":"export.start"}'
```

### Node / TypeScript

```ts
const BASE = "http://127.0.0.1:3001";
const token = process.env.AGENT_TOKEN!;

async function command(type: string, params: Record<string, unknown> = {}) {
  const res = await fetch(`${BASE}/api/agent/commands`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ type, params }),
  });
  const body = await res.json();
  if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.result;
}

const state = await command("state.get");
console.log(state.durationSeconds);
```

### Python

```python
import os, requests

BASE = "http://127.0.0.1:3001"
HEADERS = {"Authorization": f"Bearer {os.environ['AGENT_TOKEN']}"}

def command(type_, **params):
    r = requests.post(f"{BASE}/api/agent/commands",
                      headers=HEADERS, json={"type": type_, "params": params},
                      timeout=45)
    data = r.json()
    if not r.ok or not data.get("ok"):
        raise RuntimeError(data.get("error") or r.status_code)
    return data["result"]

command("text.add", text="Hello from Python", start=0, duration=2)
```

### Polling an export

`export.start` returns a `jobId`. Poll until `status` is `done`, then download:

```bash
curl -s http://127.0.0.1:3001/api/render/jobs/$JOB_ID
curl -s -o out.mp4 http://127.0.0.1:3001/api/render/jobs/$JOB_ID/file
```

---

## Safety model

- **Opt-in.** The manifest and status endpoints are readable, but every command
  route requires the token and returns `403` while the bridge is disabled.
- **Destructive commands are gated separately.** `allowDestructive` is off by
  default; `project.load`, `project.reset` and all `*.remove` commands are
  rejected with an explanatory error until it is enabled.
- **Loopback by default.** The server binds `127.0.0.1`. Binding `0.0.0.0`
  exposes the bridge to your network — do that only behind a trusted proxy, and
  rotate the token afterwards.
- **Undo still works.** Agent edits go through the same store actions as the
  UI, so a human can undo anything an agent does.
- **The token is a password.** It lives in `server/.data/settings.json`. Agent
  briefs and logs should read it from the environment, never hard-code it.

---

## Limitations

- **The editor must be open** with the bridge enabled. Commands return `503`
  otherwise; there is no headless editor process.
- **One editor session per browser tab.** Multiple tabs each connect; a command
  is broadcast to all of them and the first result wins, so drive a single tab
  for predictable edits.
- **Media cannot be uploaded through the bridge.** `clip.add` / `audio.add`
  take URLs; upload files with `POST /api/upload` or place them at a public URL
  first.
- **Agent edits are not written to a project file.** Use `project.snapshot` and
  save it yourself, or the UI's Save button.
- **Commands are not transactional.** A sequence of `clip.add` calls can be
  partially applied if one fails; read `state.get` between risky steps.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `503 No editor is connected` | Open the editor, enable the bridge, press **Save changes**, confirm the pill is green. |
| `401` | Token mismatch. Copy the token again or rotate it and update the agent. |
| `403 ... destructive` | Enable "Allow destructive commands" and save. |
| `504 Timed out` | The tab is asleep/throttled or blocked. Bring it to the foreground, or raise `timeoutMs`. |
| Event stream errors every few seconds | The server restarted; the editor reconnects automatically. If it keeps failing, the token was rotated — reopen Settings. |

A dependency-free round-trip check ships with the server:

```bash
cd server
AGENT_TOKEN=<token> node scripts/agent-smoke.mjs
```

It simulates the editor (connects to the SSE stream, answers one `state.get`)
and exits non-zero if the round trip fails.
