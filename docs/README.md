# Documentation

Everything in this folder is written for the people who run, extend or
automate ReeeeMotion.

| Document | What it covers |
| --- | --- |
| [`SETTINGS.md`](./SETTINGS.md) | The in-app Settings dialog, every option, where settings are stored, precedence and security. |
| [`STORAGE.md`](./STORAGE.md) | Media storage backends (local disk, S3-compatible, custom HTTP gateway), credentials, URL generation, testing and limitations. |
| [`AGENT_API.md`](./AGENT_API.md) | The AI-agent bridge: connecting an agent, the full command reference, SSE protocol, examples and safety model. |
| [`CODE_REVIEW.md`](./CODE_REVIEW.md) | The code/UI review that produced this release: bugs found and fixed, frontend modernisation, accessibility work and verification. |
| [`../README.md`](../README.md) | Install, run, verify, Docker, launcher scripts, project layout. |
| [`../client/public/user-guide.html`](../client/public/user-guide.html) | End-user guide served in the app at `/user-guide.html`. |
| [`../CONTRIBUTING.md`](../CONTRIBUTING.md) | Branch/commit conventions, CI, release flow. |

## How the pieces fit together

```
Browser (React + Vite)                     Node + Express                     Storage
┌────────────────────────┐   /api/*   ┌───────────────────────────┐   ┌──────────────────┐
│ Timeline store          │◀──────────▶│ /api/upload               │──▶│ local disk        │
│ @remotion/player        │            │ /api/render (+ jobs)      │   │ or S3-compatible  │
│ Settings dialog         │            │ /api/settings             │   │ or HTTP gateway   │
│ Agent bridge (SSE)      │◀──────────▶│ /api/agent (SSE + HTTP)   │   └──────────────────┘
└────────────────────────┘            └───────────────────────────┘
          ▲                                        ▲
          │ timeline JSON shared by all three      │ MP4 written to renders/
          └─────────────── compositions/ ──────────┘
```

Three rules keep the design honest:

1. **`compositions/types.ts` is the single source of truth** for the timeline
   shape. The preview, the renderer and the agent API all use it.
2. **The browser owns the timeline.** The server never edits a project; it
   renders the JSON it is given.
3. **Secrets never reach the browser.** Storage credentials and the agent
   token live in `server/.data/settings.json` (git-ignored, mode 0600) and are
   read only by the server.

## Quick links

```bash
# run the editor
cd server && npm run dev      # API on :3001
cd client && npm run dev      # UI on :5173

# verify (typecheck + tests, all packages)
npm run verify

# agent bridge round-trip (server running, agent enabled)
cd server && AGENT_TOKEN=<token> node scripts/agent-smoke.mjs
```
