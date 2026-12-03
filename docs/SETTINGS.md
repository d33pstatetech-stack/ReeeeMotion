# Settings

The editor's Settings dialog is the single place for everything that is not
part of a project: cloud storage, the AI-agent bridge, tooltip and motion
preferences, and documentation links.

Open it from:

- the **gear button** at the right of the toolbar, or
- the **Settings** button in the keyboard-shortcuts dialog, or
- the **gear menu** link in the first-run welcome card, or
- the **AI agent** status pill (opens directly on the AI agent tab).

`Esc`, a click on the backdrop, or the **×** button closes it. The dialog is a
native `<dialog>` element, so focus is trapped while it is open, restored to
the trigger on close, and the page behind it is inert to screen readers.

---

## Tabs

### General

| Option | What it does | Stored in |
| --- | --- | --- |
| **Show tooltips** | Turns every hover hint in the editor on or off. Tooltip triggers keep their labels and ARIA roles either way. | `localStorage` (`remotion-editor-ui`) |
| **Reduce motion** | Forces the no-animation path on top of the OS `prefers-reduced-motion` setting (writes `data-reduce-motion` on `<html>`). | `localStorage` |
| **Replay welcome card** | Clears the "seen" flag so the first-run card shows again on reload. | `localStorage` |
| **User guide** | Opens `/user-guide.html` in a new tab. | — |

### Cloud storage

Where uploaded media is written. See [`STORAGE.md`](./STORAGE.md) for the
provider-by-provider setup guide.

| Field | Notes |
| --- | --- |
| **Backend** | `This machine`, `S3-compatible bucket`, or `Custom HTTP storage gateway`. |
| **Endpoint URL** | S3 API endpoint, or the base URL of your upload gateway. |
| **Bucket / Region** | S3 only. Cloudflare R2 uses region `auto`. |
| **Access key ID / Secret access key** | S3 only. The secret is write-only — the server never sends it back. Leave the field blank to keep the stored value. |
| **Authorization header** | Custom-HTTP only, also write-only. |
| **Public base URL** | Where the browser reads files (CDN or public bucket). Blank = derived from the endpoint. |
| **Key prefix** | Optional folder inside the bucket, e.g. `media/`. |
| **Path-style URLs** | Use `endpoint/bucket/key` instead of `bucket.endpoint/key` (MinIO and some S3 servers). |
| **Test connection** | Writes and deletes a small probe object using the values currently in the form, including unsaved edits. |
| **Save changes** | Persists the storage config and the agent switches to the server. |

Rendered MP4s always stay in `server/renders/` — the renderer needs a local
file path, and the download is streamed from the server.

### AI agent

Turns the local AI-agent bridge on or off and manages its token. Full details
in [`AGENT_API.md`](./AGENT_API.md).

| Control | Notes |
| --- | --- |
| **Allow agents to connect** | Enables the bridge and opens the editor's SSE connection. The server must have it saved before a connection can succeed (that is why the switch is staged until **Save**). |
| **Allow destructive commands** | Permits `project.load`, `project.reset` and every `*.remove`. Off by default. |
| **Agent token** | Bearer token for every mutating endpoint. Show/hide, copy, or rotate. Rotation invalidates the old token immediately. |
| **Editor connection** | Live status of this editor's SSE stream, plus the server's connected-editor and pending-command counts. |
| **Command endpoint** | Absolute URL for agents, plus a link to the live JSON manifest. |
| **Copy agent brief** | Copies a ready-to-run curl cheat-sheet with the token filled in. |

### About & docs

Version info, the exact settings-file path, and links to the user guide, the
agent manifest and this documentation set.

---

## Where settings live

### Browser

| Key | Contents |
| --- | --- |
| `remotion-editor-timeline` | Timeline JSON + playback rate (v2 schema, auto-migrated from v1). |
| `remotion-editor-ui` | Tooltip and reduced-motion preferences. |
| `remotion-editor-help-seen` | First-run card flag. |
| `remotion-editor-recents` | Last 5 project names. |

Nothing secret is ever written to browser storage.

### Server

`server/.data/settings.json` — created on first boot, mode `0600`,
git-ignored. Override the location with `SETTINGS_FILE=/absolute/path.json`.

```json
{
  "storage": {
    "driver": "s3",
    "endpoint": "https://<account>.r2.cloudflarestorage.com",
    "bucket": "editor-media",
    "region": "auto",
    "accessKeyId": "…",
    "secretAccessKey": "…",
    "publicBaseUrl": "https://cdn.example.com",
    "keyPrefix": "media/",
    "forcePathStyle": false,
    "httpAuthorization": ""
  },
  "agent": {
    "enabled": true,
    "token": "…",
    "allowDestructive": false
  }
}
```

Environment variables seed the defaults on first boot (they do not override an
existing file):

| Environment variable | Field |
| --- | --- |
| `STORAGE_DRIVER` | `local` / `s3` / `http` |
| `STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_REGION` | S3 connection |
| `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | S3 credentials |
| `STORAGE_PUBLIC_BASE_URL`, `STORAGE_KEY_PREFIX` | Media URLs |
| `STORAGE_FORCE_PATH_STYLE=1` | MinIO-style URLs |
| `STORAGE_HTTP_AUTHORIZATION` | Custom gateway auth |
| `AGENT_ENABLED=1`, `AGENT_TOKEN=…`, `AGENT_ALLOW_DESTRUCTIVE=1` | Agent bridge |
| `SETTINGS_FILE` | Where the JSON file lives |
| `PUBLIC_HOST` | Absolute origin used to build media URLs for local storage |

## Security model

- **Secrets are write-only over HTTP.** `GET /api/settings` returns
  `hasSecretAccessKey` / `hasHttpAuthorization` booleans instead of values.
  `PUT` accepts new values but never returns them; an empty value keeps the
  stored secret.
- **The settings file is not served.** It sits outside `uploads/`, `renders/`
  and the client build, and the server never has a static route to `.data/`.
- **The API is loopback-first.** `HOST` defaults to `127.0.0.1`. If you bind
  to `0.0.0.0` for LAN access, set `CORS_ORIGIN` to the exact origin of the UI
  and treat the settings file as a credential store.
- **The agent token is only as private as your machine.** Anyone who can read
  the settings file or call the API from this host can drive the editor. Rotate
  the token if that changes.

## Backing up / resetting

- **Backup:** copy `server/.data/settings.json` (contains credentials) and the
  project `.remotion.json` files you saved.
- **Reset storage only:** open Settings → Cloud storage, choose *This machine*,
  save.
- **Reset everything:** stop the server, delete `server/.data/settings.json`,
  start again. A fresh file is created with the local backend and a new agent
  token.
- **Rotate the token:** Settings → AI agent → rotate button. Agents using the
  old token get `401` immediately.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `Could not load settings` in the dialog | The API server is not running or the proxy is misconfigured. Check `curl http://127.0.0.1:3001/api/health`. |
| **Save changes** returns a validation error | The endpoint/bucket/credentials for the selected driver are incomplete. `GET /api/settings` lists every problem in `errors`. |
| Test connection succeeds but images do not load | The browser cannot read the bucket. Set **Public base URL** to a CDN/public endpoint and allow `GET` from the editor origin (CORS) on the bucket. |
| Upload returns `502 Storage upload failed` | The backend rejected the write. The response includes the provider's message; re-run **Test connection** to see it with the same config. |
| Agent pill stays grey after enabling | Press **Save changes** — the server must persist `agent.enabled` before the SSE connection is accepted. |
