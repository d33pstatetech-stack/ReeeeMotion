import React, { useEffect, useMemo, useState } from "react";
import {
  Settings2,
  Cloud,
  Bot,
  SlidersHorizontal,
  Info,
  X,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Copy,
  RefreshCw,
  Eye,
  EyeOff,
  PlugZap,
  ExternalLink,
  ShieldCheck,
} from "lucide-react";
import { Modal } from "./Modal";
import { Tooltip } from "./Tooltip";
import { copyToClipboard } from "../lib/utils";
import { API_BASE } from "../lib/api";
import { useUiStore } from "../store/uiStore";
import { useAgentStore } from "../store/agentStore";
import {
  getAgentStatus,
  getSettings,
  rotateAgentToken,
  saveSettings,
  testStorage,
  type AgentStatus,
  type SettingsResponse,
  type StorageDriver,
} from "../lib/settingsApi";

export type SettingsTab = "general" | "storage" | "agent" | "about";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
}

interface StorageForm {
  driver: StorageDriver;
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  keyPrefix: string;
  forcePathStyle: boolean;
  httpAuthorization: string;
}

const TABS: Array<{
  id: SettingsTab;
  label: string;
  icon: React.ReactNode;
  tooltip: string;
}> = [
  {
    id: "general",
    label: "General",
    icon: <SlidersHorizontal className="h-4 w-4" />,
    tooltip: "Editor preferences stored in this browser.",
  },
  {
    id: "storage",
    label: "Cloud storage",
    icon: <Cloud className="h-4 w-4" />,
    tooltip: "Choose where uploaded media is stored: this machine or a cloud bucket.",
  },
  {
    id: "agent",
    label: "AI agent",
    icon: <Bot className="h-4 w-4" />,
    tooltip: "Let a local AI agent connect to the editor and drive it over HTTP.",
  },
  {
    id: "about",
    label: "About & docs",
    icon: <Info className="h-4 w-4" />,
    tooltip: "Version, documentation and where settings are stored.",
  },
];

const DRIVER_LABELS: Record<StorageDriver, string> = {
  local: "This machine (server/uploads)",
  s3: "S3-compatible bucket (S3, R2, MinIO, B2)",
  http: "Custom HTTP storage gateway",
};

const EMPTY_SECRET = "••••••••  (stored on the server)";

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  onClose,
  initialTab = "general",
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [form, setForm] = useState<StorageForm | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{
    kind: "ok" | "err" | "info";
    msg: string;
  } | null>(null);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [tokenVisible, setTokenVisible] = useState(false);
  // The agent switches are staged locally and only pushed to the server on
  // Save, so flipping them cannot leave the SSE connection in a half-enabled
  // state that the server would reject with 403.
  const [agentForm, setAgentForm] = useState<{
    enabled: boolean;
    allowDestructive: boolean;
  } | null>(null);

  const showTooltips = useUiStore((s) => s.showTooltips);
  const setShowTooltips = useUiStore((s) => s.setShowTooltips);
  const reduceMotion = useUiStore((s) => s.reduceMotion);
  const setReduceMotion = useUiStore((s) => s.setReduceMotion);
  const setAgentSettings = useAgentStore((s) => s.setSettings);
  const agentStatus = useAgentStore((s) => s.status);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  // Load settings from the server each time the dialog opens, so two windows
  // (or a hand-edited settings.json) never show stale values.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setNotice(null);
    getSettings()
      .then((settings) => {
        if (cancelled) return;
        setData(settings);
        setForm(toForm(settings));
        setAgentForm({
          enabled: settings.agent.enabled,
          allowDestructive: settings.agent.allowDestructive,
        });
        setAgentSettings(settings.agent);
      })
      .catch((err) =>
        setNotice({ kind: "err", msg: `Could not load settings: ${err.message}` }),
      )
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, setAgentSettings]);

  // Live agent status, only while the AI-agent tab is visible.
  useEffect(() => {
    if (!open || tab !== "agent") return;
    let cancelled = false;
    const load = () =>
      getAgentStatus()
        .then((s) => {
          if (!cancelled) setStatus(s);
        })
        .catch(() => {
          /* server offline; the connection pill already shows that */
        });
    load();
    const timer = window.setInterval(load, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, tab]);

  const endpoint = useMemo(
    () => API_BASE || (typeof window !== "undefined" ? window.location.origin : ""),
    [],
  );

  const agentEnabled = agentForm?.enabled ?? false;
  const allowDestructive = agentForm?.allowDestructive ?? false;

  function update(patch: Partial<StorageForm>) {
    setForm((f) => (f ? { ...f, ...patch } : f));
  }

  async function onSave() {
    if (!form) return;
    setSaving(true);
    setNotice(null);
    try {
      const saved = await saveSettings({
        storage: form,
        agent: { enabled: agentEnabled, allowDestructive },
      });
      setData(saved);
      // Clear write-only secret fields after a successful save.
      setForm({ ...toForm(saved), secretAccessKey: "", httpAuthorization: "" });
      setAgentForm({
        enabled: saved.agent.enabled,
        allowDestructive: saved.agent.allowDestructive,
      });
      // This (re)starts the SSE connection with the saved token + switch.
      setAgentSettings(saved.agent);
      setNotice({ kind: "ok", msg: "Settings saved." });
    } catch (err) {
      setNotice({ kind: "err", msg: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function onTest() {
    if (!form) return;
    setTesting(true);
    setNotice(null);
    try {
      const result = await testStorage({ storage: form });
      setNotice({
        kind: result.ok ? "ok" : "err",
        msg: result.ok
          ? `Connection OK — ${result.detail}`
          : `Connection failed — ${result.detail}`,
      });
    } finally {
      setTesting(false);
    }
  }

  async function onRotateToken() {
    try {
      const { token } = await rotateAgentToken();
      setData((d) => (d ? { ...d, agent: { ...d.agent, token } } : d));
      setAgentSettings({
        enabled: agentEnabled,
        allowDestructive,
        token,
      });
      setNotice({
        kind: "ok",
        msg: "New token generated. Agents using the old token are now rejected.",
      });
      setTokenVisible(true);
    } catch (err) {
      setNotice({ kind: "err", msg: (err as Error).message });
    }
  }

  async function onCopy(text: string, label: string) {
    const ok = await copyToClipboard(text);
    setNotice(
      ok
        ? { kind: "ok", msg: `${label} copied to the clipboard.` }
        : { kind: "err", msg: "Could not copy to the clipboard." },
    );
  }

  const token = data?.agent.token ?? "";
  const brief = buildAgentBrief(endpoint, token);

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy="settings-title"
      className="modal-panel"
      testId="settings-dialog"
    >
      <div className="flex max-h-[86vh] w-[920px] max-w-[94vw] flex-col overflow-hidden rounded-2xl bg-ink-700/95 shadow-2xl ring-1 ring-white/10 backdrop-blur-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/5 bg-gradient-to-br from-accent-violet/20 via-ink-700 to-ink-700 px-5 py-4">
          <div className="flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-violet-300" />
            <h2 id="settings-title" className="text-sm font-semibold text-zinc-50">
              Settings
            </h2>
            {data ? (
              <span className="ml-2 hidden font-mono text-[10px] text-zinc-500 sm:inline">
                {data.settingsFile}
              </span>
            ) : null}
          </div>
          <Tooltip content="Close settings (Esc).">
            <button
              onClick={onClose}
              aria-label="Close settings"
              className="grid h-7 w-7 place-items-center rounded text-zinc-400 transition-smooth hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Tabs */}
          <nav
            aria-label="Settings sections"
            className="grid shrink-0 grid-cols-2 gap-1 border-b border-white/5 p-2 sm:flex sm:w-48 sm:flex-col sm:border-b-0 sm:border-r"
          >
            {TABS.map((t) => (
              <Tooltip key={t.id} content={t.tooltip} side="right">
                <button
                  onClick={() => setTab(t.id)}
                  aria-current={tab === t.id ? "page" : undefined}
                  className={
                    "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-smooth " +
                    (tab === t.id
                      ? "bg-accent-violet/25 text-violet-100 ring-1 ring-accent-violet/40"
                      : "text-zinc-300 hover:bg-white/5 hover:text-zinc-100")
                  }
                >
                  {t.icon}
                  <span className="truncate">{t.label}</span>
                </button>
              </Tooltip>
            ))}
          </nav>

          {/* Body */}
          <div className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-5">
            {loading ? (
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading settings…
              </div>
            ) : null}

            {tab === "general" ? (
              <section aria-label="General preferences" className="space-y-5">
                <SectionHeading
                  icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
                  title="Editor preferences"
                  hint="Stored in this browser only."
                />
                <Toggle
                  label="Show tooltips"
                  tooltip="Hover hints for every button, slider and option in the editor. Turn off for a quieter interface."
                  checked={showTooltips}
                  onChange={setShowTooltips}
                />
                <Toggle
                  label="Reduce motion"
                  tooltip="Disable non-essential animations and transitions across the editor. Your operating-system setting is always respected as well."
                  checked={reduceMotion}
                  onChange={setReduceMotion}
                />
                <div className="rounded-lg bg-ink-800/60 p-3 text-[11px] leading-relaxed text-zinc-400 ring-1 ring-white/5">
                  Timeline, playback rate and UI preferences are saved locally.
                  Media files live on the server — configure where in{" "}
                  <button
                    className="font-medium text-violet-300 underline decoration-violet-500/40 underline-offset-2 hover:text-violet-200"
                    onClick={() => setTab("storage")}
                  >
                    Cloud storage
                  </button>
                  .
                </div>
                <div className="flex flex-wrap gap-2">
                  <Tooltip content="Show the first-run welcome card again next time the editor loads.">
                    <button
                      onClick={() => {
                        localStorage.removeItem("remotion-editor-help-seen");
                        setNotice({
                          kind: "ok",
                          msg: "Welcome card will show on the next reload.",
                        });
                      }}
                      className="rounded-md bg-white/5 px-3 py-1.5 text-xs text-zinc-200 ring-1 ring-white/10 transition-smooth hover:bg-white/10"
                    >
                      Replay welcome card
                    </button>
                  </Tooltip>
                  <Tooltip content="Open the full user guide in a new tab (Quickstart, properties, shortcuts, exporting, glossary).">
                    <a
                      href="/user-guide.html"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-3 py-1.5 text-xs text-zinc-200 ring-1 ring-white/10 transition-smooth hover:bg-white/10"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> User guide
                    </a>
                  </Tooltip>
                </div>
              </section>
            ) : null}

            {tab === "storage" && form ? (
              <section aria-label="Cloud storage" className="space-y-4">
                <SectionHeading
                  icon={<Cloud className="h-3.5 w-3.5" />}
                  title="Media storage backend"
                  hint="Uploads go here. Rendered MP4s always stay on the server."
                />

                <Field
                  label="Backend"
                  tooltip="Where uploaded videos, images and audio are written. Changing this affects new uploads only."
                >
                  <select
                    value={form.driver}
                    onChange={(e) =>
                      update({ driver: e.target.value as StorageDriver })
                    }
                    className="input"
                  >
                    {(Object.keys(DRIVER_LABELS) as StorageDriver[]).map((d) => (
                      <option key={d} value={d} className="bg-ink-800">
                        {DRIVER_LABELS[d]}
                      </option>
                    ))}
                  </select>
                </Field>

                {form.driver !== "local" ? (
                  <>
                    <Field
                      label="Endpoint URL"
                      tooltip={
                        form.driver === "s3"
                          ? "S3 API endpoint, e.g. https://s3.us-east-1.amazonaws.com or https://<account>.r2.cloudflarestorage.com"
                          : "Base URL of your upload gateway. Files are PUT to <endpoint>/<filename> and deleted with DELETE."
                      }
                    >
                      <input
                        className="input"
                        value={form.endpoint}
                        onChange={(e) => update({ endpoint: e.target.value })}
                        placeholder="https://s3.us-east-1.amazonaws.com"
                        spellCheck={false}
                      />
                    </Field>

                    {form.driver === "s3" ? (
                      <>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field
                            label="Bucket"
                            tooltip="Name of the bucket that receives media files."
                          >
                            <input
                              className="input"
                              value={form.bucket}
                              onChange={(e) => update({ bucket: e.target.value })}
                              placeholder="my-media-bucket"
                              spellCheck={false}
                            />
                          </Field>
                          <Field
                            label="Region"
                            tooltip="AWS region of the bucket. Cloudflare R2 uses 'auto'."
                          >
                            <input
                              className="input"
                              value={form.region}
                              onChange={(e) => update({ region: e.target.value })}
                              placeholder="auto"
                              spellCheck={false}
                            />
                          </Field>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field
                            label="Access key ID"
                            tooltip="Access key of a user that can PutObject and DeleteObject on this bucket."
                          >
                            <input
                              className="input"
                              value={form.accessKeyId}
                              onChange={(e) =>
                                update({ accessKeyId: e.target.value })
                              }
                              placeholder="AKIA…"
                              spellCheck={false}
                              autoComplete="off"
                            />
                          </Field>
                          <Field
                            label="Secret access key"
                            tooltip="Stored only in the server's settings file and never sent back to the browser. Leave blank to keep the stored value."
                          >
                            <input
                              className="input"
                              type="password"
                              value={form.secretAccessKey}
                              onChange={(e) =>
                                update({ secretAccessKey: e.target.value })
                              }
                              placeholder={
                                data?.storage.hasSecretAccessKey
                                  ? EMPTY_SECRET
                                  : "Required"
                              }
                              autoComplete="new-password"
                            />
                          </Field>
                        </div>
                        <Toggle
                          label="Path-style URLs"
                          tooltip="Use endpoint/bucket/key instead of bucket.endpoint/key. Required by MinIO and some self-hosted S3 servers."
                          checked={form.forcePathStyle}
                          onChange={(v) => update({ forcePathStyle: v })}
                        />
                      </>
                    ) : (
                      <Field
                        label="Authorization header"
                        tooltip="Optional value sent as the Authorization header on every PUT/DELETE. Write-only: leave blank to keep the stored secret."
                      >
                        <input
                          className="input"
                          type="password"
                          value={form.httpAuthorization}
                          onChange={(e) =>
                            update({ httpAuthorization: e.target.value })
                          }
                          placeholder={
                            data?.storage.hasHttpAuthorization
                              ? EMPTY_SECRET
                              : "Bearer … (optional)"
                          }
                          autoComplete="new-password"
                        />
                      </Field>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field
                        label="Public base URL"
                        tooltip="Where the browser can read the files, e.g. a CDN or public bucket URL. Leave blank to derive it from the endpoint."
                      >
                        <input
                          className="input"
                          value={form.publicBaseUrl}
                          onChange={(e) =>
                            update({ publicBaseUrl: e.target.value })
                          }
                          placeholder="https://cdn.example.com"
                          spellCheck={false}
                        />
                      </Field>
                      <Field
                        label="Key prefix"
                        tooltip="Optional folder inside the bucket, e.g. 'media/' — keeps editor uploads out of the bucket root."
                      >
                        <input
                          className="input"
                          value={form.keyPrefix}
                          onChange={(e) => update({ keyPrefix: e.target.value })}
                          placeholder="media/"
                          spellCheck={false}
                        />
                      </Field>
                    </div>
                  </>
                ) : (
                  <div className="rounded-lg bg-ink-800/60 p-3 text-[11px] leading-relaxed text-zinc-400 ring-1 ring-white/5">
                    Files are written to <code>server/uploads/</code> and served
                    from <code>/uploads/</code>. Nothing leaves this machine.
                  </div>
                )}

                {data?.errors?.length ? (
                  <Notice kind="err" msg={data.errors.join(" ")} />
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Tooltip content="Perform a real write + delete against the backend using the values above (including unsaved changes).">
                    <button
                      onClick={onTest}
                      disabled={testing}
                      className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-100 ring-1 ring-white/10 transition-smooth hover:bg-white/10 disabled:opacity-50"
                    >
                      {testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="h-3.5 w-3.5" />
                      )}
                      Test connection
                    </button>
                  </Tooltip>
                  <Tooltip content="Save the storage backend and agent settings to the server's settings file.">
                    <button
                      onClick={onSave}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-smooth hover:bg-indigo-400 disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      Save changes
                    </button>
                  </Tooltip>
                </div>

                <div className="rounded-lg bg-ink-800/60 p-3 text-[11px] leading-relaxed text-zinc-400 ring-1 ring-white/5">
                  Credentials are written to{" "}
                  <code>{data?.settingsFile ?? ".data/settings.json"}</code> on
                  the server (mode 0600) and are never returned to the browser.
                  See <code>docs/STORAGE.md</code> for per-provider examples.
                </div>
              </section>
            ) : null}

            {tab === "agent" ? (
              <section aria-label="AI agent bridge" className="space-y-4">
                <SectionHeading
                  icon={<Bot className="h-3.5 w-3.5" />}
                  title="AI agent bridge"
                  hint="Drive the timeline from a local agent over HTTP."
                />

                <Toggle
                  label="Allow agents to connect"
                  tooltip="Opens a Server-Sent Events stream from this editor to the local server. An agent with the token below can then read and edit the timeline."
                  checked={agentEnabled}
                  onChange={(v) =>
                    setAgentForm({
                      enabled: v,
                      allowDestructive,
                    })
                  }
                />
                <Toggle
                  label="Allow destructive commands"
                  tooltip="Permit commands that delete or replace work (project.load, project.reset, *.remove). Leave off to let agents only add and adjust."
                  checked={allowDestructive}
                  onChange={(v) =>
                    setAgentForm({ enabled: agentEnabled, allowDestructive: v })
                  }
                />

                <Field
                  label="Agent token"
                  tooltip="Bearer token required by every mutating agent endpoint. Treat it like a password; rotate it if it leaks."
                >
                  <div className="flex gap-2">
                    <input
                      className="input font-mono"
                      readOnly
                      type={tokenVisible ? "text" : "password"}
                      value={token || "…"}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <Tooltip content="Show or hide the token.">
                      <button
                        onClick={() => setTokenVisible((v) => !v)}
                        aria-label={tokenVisible ? "Hide token" : "Show token"}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-white/5 text-zinc-300 ring-1 ring-white/10 transition-smooth hover:bg-white/10"
                      >
                        {tokenVisible ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </Tooltip>
                    <Tooltip content="Copy the token to the clipboard.">
                      <button
                        onClick={() => onCopy(token, "Agent token")}
                        aria-label="Copy agent token"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-white/5 text-zinc-300 ring-1 ring-white/10 transition-smooth hover:bg-white/10"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                    <Tooltip content="Generate a new token. Every agent using the old token is locked out immediately.">
                      <button
                        onClick={onRotateToken}
                        aria-label="Rotate agent token"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-white/5 text-zinc-300 ring-1 ring-white/10 transition-smooth hover:bg-white/10"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  </div>
                </Field>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg bg-ink-800/60 p-3 text-[11px] ring-1 ring-white/5">
                    <div className="mb-1 font-medium uppercase tracking-wider text-zinc-500">
                      Editor connection
                    </div>
                    <div className="flex items-center gap-1.5 text-zinc-200">
                      <span
                        className={
                          "inline-block h-2 w-2 rounded-full " +
                          (agentStatus === "connected"
                            ? "bg-emerald-400"
                            : agentStatus === "error"
                              ? "bg-rose-400"
                              : "bg-zinc-500")
                        }
                      />
                      {agentStatus === "connected"
                        ? "Connected to the bridge"
                        : agentStatus === "connecting"
                          ? "Connecting…"
                          : agentStatus === "error"
                            ? "Connection error"
                            : "Bridge off"}
                    </div>
                    <div className="mt-1 text-zinc-500">
                      {status
                        ? `${status.connectedEditors} editor session(s) · ${status.pendingCommands} pending`
                        : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg bg-ink-800/60 p-3 text-[11px] ring-1 ring-white/5">
                    <div className="mb-1 font-medium uppercase tracking-wider text-zinc-500">
                      Command endpoint
                    </div>
                    <code className="break-all font-mono text-zinc-200">
                      {endpoint}/api/agent/commands
                    </code>
                    <a
                      href={`${endpoint}/api/agent/manifest`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-violet-300 hover:text-violet-200"
                    >
                      <ExternalLink className="h-3 w-3" /> Command manifest (JSON)
                    </a>
                  </div>
                </div>

                <div className="rounded-lg bg-ink-800/60 p-3 ring-1 ring-white/5">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                      Try it
                    </span>
                    <Tooltip content="Copy a ready-to-use curl command with your token filled in.">
                      <button
                        onClick={() => onCopy(brief, "Agent brief")}
                        className="inline-flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-[10px] text-zinc-300 transition-smooth hover:bg-white/10"
                      >
                        <Copy className="h-3 w-3" /> Copy agent brief
                      </button>
                    </Tooltip>
                  </div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-zinc-300">
                    {brief}
                  </pre>
                </div>

                <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 p-3 text-[11px] leading-relaxed text-amber-100 ring-1 ring-amber-400/30">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    The bridge listens on the same host as the API (127.0.0.1 by
                    default) and every mutating call needs the token. Full
                    reference: <code>docs/AGENT_API.md</code>.
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Tooltip content="Persist the two switches above to the server settings file.">
                    <button
                      onClick={onSave}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-smooth hover:bg-indigo-400 disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      Save changes
                    </button>
                  </Tooltip>
                </div>
              </section>
            ) : null}

            {tab === "about" ? (
              <section aria-label="About and documentation" className="space-y-4">
                <SectionHeading
                  icon={<Info className="h-3.5 w-3.5" />}
                  title="Remotion Video Editor"
                  hint="Local, open-source, Apache-2.0."
                />
                <dl className="grid gap-2 text-xs text-zinc-300">
                  <Row k="Frontend" v="React 18 · Vite · Tailwind · Radix" />
                  <Row k="Preview" v="@remotion/player" />
                  <Row k="Export" v="@remotion/renderer → MP4 (H.264)" />
                  <Row
                    k="Settings file"
                    v={data?.settingsFile ?? ".data/settings.json"}
                  />
                </dl>
                <div className="space-y-2 text-xs">
                  <DocLink
                    href="/user-guide.html"
                    title="User guide"
                    detail="Quickstart, every property, shortcuts, exporting, glossary."
                  />
                  <DocLink
                    href={`${endpoint}/api/agent/manifest`}
                    title="Agent command manifest"
                    detail="Machine-readable list of every command an agent can send."
                  />
                  <DocLink
                    href="https://github.com/d33pstatetech-stack/ReeeeMotion"
                    title="Repository & developer docs"
                    detail="docs/STORAGE.md · docs/AGENT_API.md · docs/SETTINGS.md · docs/CODE_REVIEW.md"
                  />
                </div>
              </section>
            ) : null}

            {notice ? <Notice kind={notice.kind} msg={notice.msg} /> : null}
          </div>
        </div>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

const SectionHeading: React.FC<{
  icon: React.ReactNode;
  title: string;
  hint?: string;
}> = ({ icon, title, hint }) => (
  <div>
    <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-200">
      {icon}
      {title}
    </div>
    {hint ? <p className="mt-1 text-[11px] text-zinc-500">{hint}</p> : null}
  </div>
);

const Field: React.FC<{
  label: string;
  tooltip: string;
  children: React.ReactNode;
}> = ({ label, tooltip, children }) => (
  <Tooltip content={tooltip} side="left">
    <div className="block" role="group" aria-label={label}>
      <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
        {label}
      </div>
      {children}
    </div>
  </Tooltip>
);

const Toggle: React.FC<{
  label: string;
  tooltip: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}> = ({ label, tooltip, checked, onChange }) => (
  <Tooltip content={tooltip} side="left">
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-lg bg-ink-800/60 px-3 py-2 text-left ring-1 ring-white/5 transition-smooth hover:bg-ink-800"
    >
      <span className="text-xs text-zinc-200">{label}</span>
      <span
        className={
          "relative h-5 w-9 shrink-0 rounded-full transition-smooth " +
          (checked ? "bg-indigo-500" : "bg-white/15")
        }
      >
        <span
          className={
            "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-smooth " +
            (checked ? "left-[18px]" : "left-0.5")
          }
        />
      </span>
    </button>
  </Tooltip>
);

const Notice: React.FC<{ kind: "ok" | "err" | "info"; msg: string }> = ({
  kind,
  msg,
}) => (
  <div
    role={kind === "err" ? "alert" : "status"}
    className={
      "mt-3 flex items-start gap-2 rounded-md px-3 py-2 text-[11px] ring-1 " +
      (kind === "ok"
        ? "bg-emerald-500/10 text-emerald-200 ring-emerald-400/30"
        : kind === "err"
          ? "bg-rose-500/10 text-rose-200 ring-rose-400/30"
          : "bg-white/5 text-zinc-300 ring-white/10")
    }
  >
    {kind === "ok" ? (
      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
    ) : kind === "err" ? (
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
    ) : (
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
    )}
    <span>{msg}</span>
  </div>
);

const Row: React.FC<{ k: string; v: string }> = ({ k, v }) => (
  <div className="flex items-baseline justify-between gap-4 border-b border-white/5 pb-1.5">
    <dt className="text-zinc-500">{k}</dt>
    <dd className="truncate font-mono text-[11px] text-zinc-300">{v}</dd>
  </div>
);

const DocLink: React.FC<{ href: string; title: string; detail: string }> = ({
  href,
  title,
  detail,
}) => (
  <Tooltip content={`Open ${title.toLowerCase()} in a new tab.`} side="left">
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-start gap-2 rounded-lg bg-ink-800/60 p-3 ring-1 ring-white/5 transition-smooth hover:bg-ink-800"
    >
      <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-300" />
      <span>
        <span className="block text-xs font-medium text-zinc-100">{title}</span>
        <span className="mt-0.5 block text-[11px] text-zinc-500">{detail}</span>
      </span>
    </a>
  </Tooltip>
);

function toForm(settings: SettingsResponse): StorageForm {
  const { storage } = settings;
  return {
    driver: storage.driver,
    endpoint: storage.endpoint,
    bucket: storage.bucket,
    region: storage.region,
    accessKeyId: storage.accessKeyId,
    secretAccessKey: "",
    publicBaseUrl: storage.publicBaseUrl,
    keyPrefix: storage.keyPrefix,
    forcePathStyle: storage.forcePathStyle,
    httpAuthorization: "",
  };
}

/** Copy-paste starting point for any agent / LLM tool loop. */
function buildAgentBrief(endpoint: string, token: string): string {
  return [
    "# Remotion Video Editor — agent brief",
    `Command endpoint: POST ${endpoint}/api/agent/commands`,
    `Auth header: Authorization: Bearer ${token || "<token>"}`,
    `Manifest: GET ${endpoint}/api/agent/manifest`,
    "",
    "# Read the current project",
    `curl -s ${endpoint}/api/agent/commands -H "Authorization: Bearer ${token || "<token>"}" -H "Content-Type: application/json" -d '{"type":"state.get"}'`,
    "",
    "# Add a text overlay, then read the state back",
    `curl -s ${endpoint}/api/agent/commands -H "Authorization: Bearer ${token || "<token>"}" -H "Content-Type: application/json" -d '{"type":"text.add","params":{"text":"Made by an agent","start":0,"duration":3}}'`,
    "",
    "# Start an MP4 export (poll GET /api/render/jobs/<jobId>)",
    `curl -s ${endpoint}/api/agent/commands -H "Authorization: Bearer ${token || "<token>"}" -H "Content-Type: application/json" -d '{"type":"export.start"}'`,
  ].join("\n");
}
