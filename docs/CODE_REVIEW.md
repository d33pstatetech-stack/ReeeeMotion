# Code & UI review

This release is the result of a full review of the editor: correctness,
frontend practice, accessibility, documentation, and the two new capabilities
requested alongside it (cloud storage settings and an AI-agent bridge).

Everything below was verified with the commands listed at the end unless it is
explicitly marked **not verified**.

---

## Bugs found and fixed

### 1. Every clip drag created two undo entries

`client/src/components/Timeline.tsx` called `beginInteraction()` in the video
clip's `onPointerDown` **and** again inside `startDrag()`. Each pointer-down
therefore pushed two identical history snapshots, so one Ctrl+Z barely moved
the clip back.

**Fix:** the extra call was removed; `startDrag()` remains the single owner of
the gesture. Regression test: *"nested begin/end pairs do not duplicate the
snapshot"*.

### 2. Long drags split into several undo steps; plain clicks created no-op steps

`client/src/store/timelineStore.ts` used a 250 ms debounce for history. A drag
slower than 250 ms pushed extra snapshots mid-gesture, while `beginInteraction()`
pushed a snapshot eagerly on pointer-down — so clicking a clip (selection only)
added an undo entry that changed nothing.

**Fix:** history is now interaction-aware. `beginInteraction()` *arms* a
snapshot; the first mutation during the gesture pushes it exactly once; further
mutations are folded in; `endInteraction()` drops an unused snapshot. A
select-only click leaves history untouched. Tests: *"folds a whole drag into a
single undo step"*, *"a select-only click (no mutation) leaves no undo entry"*.

### 3. Deleting a non-existent asset recorded history

`removeAsset()` pushed a snapshot before checking whether the asset existed.

**Fix:** early return when the id is unknown.

### 4. Preview controls desynchronised the playhead

- **Skip to start** called `player.seekTo(0)` but left the store's
  `currentFrame` untouched, so the timecode chip (and the playhead) stayed where
  they were.
- **Loop** was labelled as looping but only seeked to 0 and played once; it did
  not loop, and the button never showed an active state.
- When playback ran off the end, the store still said `isPlaying: true`, so the
  play button showed "pause" for a stopped player.

**Fix:** a `seekToSeconds()` helper moves the player *and* the store; loop is a
real toggle (`aria-pressed`) that restarts playback at the end; reaching the end
with loop off sets `isPlaying: false`.

### 5. Editing a property yanked the playhead

The "jump to the selected clip" effect depended on `timeline.clips`, so every
clip mutation (a slider drag, a trim) re-ran `seekTo` and snapped the playhead
back to the clip start.

**Fix:** the effect now depends only on the selected clip id and reads the clip
from the store when the selection changes.

### 6. Spread-based duration calculation

`Preview.tsx` computed the timeline length with
`Math.max(1, ...clips.map(...), ...audioClips.map(...), ...textClips.map(...))`.
With thousands of clips that throws `RangeError: Maximum call stack size
exceeded`. **Fix:** use the shared `timelineEndSeconds()` helper (the same one
the renderer uses), which loops instead of spreading.

### 7. Media Bin could not re-upload the same file

The hidden `<input type="file">` was never reset, so choosing the same file
twice in a row did nothing.

**Fix:** reset `input.value` after every change (the toolbar's file input
already did this).

### 8. Oversized files were only rejected by the server

A 2 GB drop was streamed to the server just to be rejected by multer.

**Fix:** the bin checks each file against the 500 MB cap (and the 20-file batch
cap) before uploading, with a named error message.

### 9. Keyboard shortcuts fired inside modals and on switches

- The global handler only skipped Radix dialogs. Our modals were custom divs, so
  Space/arrows/Delete acted on the timeline while a dialog was open.
- Pressing Space with an ARIA `switch`/`checkbox` focused both toggled the
  control and started playback.

**Fix:** modals are now native `<dialog>` elements and the handler ignores
events while any `dialog[open]` exists; ARIA switches, checkboxes, radios and
sliders are excluded.

### 10. Server uploads ignored storage configuration

`DELETE /api/upload/:filename` always unlinked a local path, and uploads always
went to disk, so a configured cloud backend could never be used.

**Fix:** uploads flow through the new storage abstraction; staged files are
removed after a cloud upload (and on failure); delete works per driver;
filenames are validated before any filesystem call.

### 11. Re-opening Settings claimed the agent was still connecting

Found while verifying the new UI in a browser: `agentStore.setSettings()`
unconditionally set the connection status to `connecting`. The Settings dialog
re-reads settings every time it opens, so simply re-opening it reset a live
"Connected" badge to "Connecting…" even though the SSE stream was still up.

**Fix:** the store now only moves to `connecting` when nothing is connected
yet, and leaves `connected` / `error` alone; opening the dialog is idempotent.

### 12. Disconnected agent sessions were counted forever

SSE sessions were only removed on the request's `close` event. A dev proxy (or
nginx) can keep the upstream socket open after the browser tab goes away, so
`connectedEditors` kept climbing and `POST /commands` could broadcast to dead
streams.

**Fix:** sessions are only counted/broadcast to while their response is
writable, and the 15-second heartbeat drops unusable ones (plus `res` close and
error handlers). Verified: after an editor disconnects,
`GET /api/agent/status` reports `connectedEditors: 0`.

### 13. Settings tabs overflowed on narrow screens

The tab rail was a horizontally scrolling strip; below ~400 px the "AI agent"
and "About & docs" tabs were off-screen with no affordance. The editor's
three-pane grid also overflowed horizontally at that width.

**Fix:** tabs become a 2×2 grid under `sm`; the editor grid collapses to a
single scrollable column under `lg` (Media Bin → Preview/Timeline → Inspector).
Confirmed in a 344 px viewport and at 1280 px.

### 14. Missing response hardening

The API sent no `X-Content-Type-Options` / `Referrer-Policy` headers even though
it serves user-uploaded media. **Fix:** both are set globally.

### 15. Timeline lanes painted in saturated solid colour

`tailwind.config.js` defined `backgroundImage["lane-video"]` while
`colors.lane.video` already existed, so `bg-lane-video` emitted **both** a
background-colour and a background-image utility for the same class name. The
colour won, and the empty lanes rendered as full-opacity indigo/emerald/cyan
blocks with barely readable placeholder text. **Fix:** the gradients are named
`lane-grad-*`, so each lane now shows the intended 10% → 4% wash and the
"Drop video / audio" hints keep their contrast.

### 16. Header and Export button overflowed the viewport

The app shell was `grid h-screen grid-rows-[auto_1fr]` with no column template,
so its implicit `auto` column sized to max-content — the timeline's 800 px
minimum track stretched the whole page, and the header inherited that width.
Inside the header, flexbox shrank the `Export MP4` button to a two-word stub and
pushed it off-screen at 1280 px. **Fix:** the shell is now `grid-cols-1` (a
`minmax(0,1fr)` column); the toolbar keeps history/canvas/docs/settings/Export
in a pinned, non-shrinking cluster and wraps to a second row below `lg`; canvas,
guide and agent-status controls hide below `lg` so the primary action always
fits. Measured at 344 / 768 / 1024 / 1280 px: `scrollWidth === innerWidth` and
the Export button fully visible at every width.

---

## Frontend, design and accessibility work

- **Native `<dialog>` modals.** `Modal.tsx` uses `showModal()`, which provides
  focus trapping, focus restoration, Escape handling, an inert background and a
  real `::backdrop` — all things the previous hand-rolled overlays lacked. The
  Settings, keyboard-shortcuts and welcome dialogs all use it.
- **Reduced motion.** The stylesheet honours `prefers-reduced-motion` and an
  in-app override writes `data-reduce-motion` on `<html>`.
- **Visible focus.** A global `:focus-visible` ring covers buttons, links,
  inputs and anything focusable; clip delete buttons also appear on
  `group-focus-within`.
- **Labels and roles.** Icon-only buttons got `aria-label`s (zoom, delete,
  token copy/show/rotate, close, jump-to-start, loop); toggles are real
  `role="switch"` controls with `aria-checked`; notices use `role="status"` /
  `role="alert"`.
- **Tooltips everywhere.** Every toolbar control, timeline control, inspector
  field, media-bin action and every new settings field has a tooltip explaining
  what it does and its units/limits. Tooltips are user-disableable.
- **Layout robustness.** The toolbar keeps the primary action pinned and wraps
  onto a second scrollable row below `lg` (no page-level horizontal overflow at
  344–1280 px); the settings dialog is responsive (tabs become a 2×2 grid) and
  capped at `94vw`/`86vh`; the editor grid collapses to one scrollable column
  below `lg`.
- **No secrets in the browser.** Storage credentials stay server-side; the UI
  shows only "secret is stored" flags. Agent toggle changes are staged until
  Save, avoiding a half-enabled connection the server would reject.
- **Consistent design language.** New surfaces reuse the existing dark-violet
  tokens, `transition-smooth`, glow shadows and the vendored Inter font; no new
  dependencies were added.

---

## New capabilities

### Settings interface (toolbar → gear)

Four tabs — General, Cloud storage, AI agent, About & docs — with validation,
a **Test connection** probe that exercises the real backend, secret-preserving
saves, token rotation and live agent status. Backed by
`GET/PUT /api/settings`, `POST /api/settings/storage/test` and
`POST /api/settings/agent/token`.

### Cloud storage backends

`server/src/lib/storage.ts` implements `local`, `s3` (SigV4, AWS S3 / R2 /
MinIO / B2) and `http` (custom gateway) drivers with put/delete/probe, plus URL
construction from a public base URL or the bucket endpoint. Settings persist to
`server/.data/settings.json` (0600, git-ignored). Docs: [`STORAGE.md`](./STORAGE.md).

### AI agent bridge

`server/src/routes/agent.ts` + `client/src/agent/commands.ts` +
`client/src/hooks/useAgentBridge.ts`: an SSE command channel with bearer-token
auth, a 20-command manifest, destructive-command gating, timeouts and result
routing. Agent edits go through the normal store actions, so they are undoable
and visible live. Docs: [`AGENT_API.md`](./AGENT_API.md).

### Documentation

`docs/README.md`, `docs/SETTINGS.md`, `docs/STORAGE.md`, `docs/AGENT_API.md`,
this review, a new user-guide section, and repeatable smoke tests
(`server/scripts/agent-smoke.mjs`, `server/scripts/verify-sigv4.ts`).

---

## Verification performed

```bash
# client + server typecheck
cd client && npx tsc --noEmit          # 0 errors
cd ../server && npx tsc --noEmit       # 0 errors

# unit tests (includes the new history regressions)
cd client && npx vitest run            # 5 files, 102 tests passed

# SigV4 against AWS's published reference signature
cd server && npx tsx scripts/verify-sigv4.ts   # ✓ matches f0e8bdb8…bdb41

# live server checks (Express on :3002, temp settings file)
GET  /api/health                       # storage + agent state reported
GET  /api/settings                     # secrets redacted, validation errors listed
PUT  /api/settings (incomplete S3)     # 400 + per-field errors
PUT  /api/settings (local)             # 200
POST /api/settings/storage/test        # 200 "Writable: …/uploads"
PUT  /api/settings (agent enabled)     # 200
GET  /api/agent/status                 # enabled: true
GET  /api/agent/manifest               # 20 commands
POST /api/agent/commands               # 503 with no editor, 401 bad token,
                                       # 403 destructive command
AGENT_TOKEN=… node scripts/agent-smoke.mjs  # ✓ full SSE round trip
# HTTP gateway driver against a local sink
POST /api/settings/storage/test        # ✓ PUT + DELETE probe
POST /api/upload                       # PUT /media/<file> (70 bytes) via gateway
DELETE /api/upload/<file>              # DELETE /media/<file>, staging file gone
```

A browser pass (Chromium, 344 px and 1280 px viewports) additionally
confirmed: the editor renders with no console errors, the Settings dialog opens
and lays out correctly on both widths, enabling the bridge in the UI saves and
connects (`connectedEditors: 1`), and `text.add` sent from outside the browser
appeared in the live timeline (`state.get` returned it).

### Not verified

- **A real S3/R2/MinIO bucket round trip.** The signing algorithm matches AWS's
  published signature exactly, but no live bucket was available in this
  environment; run **Test connection** against your bucket once.
- **Uploading a real video file through the UI.** Uploads were exercised over
  HTTP with a PNG (local and HTTP-gateway drivers); the Media Bin's drag/drop
  path and a long video were not driven in the browser.
- **Exhaustive interaction testing** of every control; changes are covered by
  typechecking, unit tests, focused API checks and the browser pass above.
- **The export pipeline** was not re-rendered end to end in this environment
  (it needs the headless Chromium download); the `export.start` command path is
typed and wired to the existing, previously verified job API.
