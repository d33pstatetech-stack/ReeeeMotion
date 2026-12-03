/**
 * Persistent, server-side application settings.
 *
 * Two things live here:
 *   1. `storage` — which object-storage backend media uploads go to, plus
 *      its credentials. Credentials are stored on the machine that runs the
 *      server (never in localStorage / never in a share URL) and are
 *      redacted before ever being sent back to the browser.
 *   2. `agent` — the token + switches for the local AI-agent bridge.
 *
 * The file is a plain JSON blob so it is easy to inspect, back up or edit by
 * hand. It is git-ignored via the `.data/` pattern in .gitignore.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";

export type StorageDriver = "local" | "s3" | "http";

export interface StorageSettings {
  driver: StorageDriver;
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Optional CDN / public bucket URL used to build media URLs. */
  publicBaseUrl: string;
  /** Prefix (folder) inside the bucket, e.g. "media/". */
  keyPrefix: string;
  /** MinIO and some other S3-compatible servers need path-style URLs. */
  forcePathStyle: boolean;
  /** Custom-HTTP driver only: value for the Authorization header. */
  httpAuthorization: string;
}

export interface AgentSettings {
  enabled: boolean;
  /** Bearer token required by every mutating agent endpoint. */
  token: string;
  /** Allow commands that delete or replace existing work. */
  allowDestructive: boolean;
}

export interface AppSettings {
  storage: StorageSettings;
  agent: AgentSettings;
}

/** What the browser is allowed to see. Secrets are replaced by flags. */
export interface RedactedSettings {
  storage: Omit<StorageSettings, "secretAccessKey" | "httpAuthorization"> & {
    hasSecretAccessKey: boolean;
    hasHttpAuthorization: boolean;
  };
  agent: AgentSettings;
  /** Where the settings file lives, so the UI can show it. */
  settingsFile: string;
}

const DEFAULT_SETTINGS: AppSettings = {
  storage: {
    driver: (process.env.STORAGE_DRIVER as StorageDriver) || "local",
    endpoint: process.env.STORAGE_ENDPOINT ?? "",
    bucket: process.env.STORAGE_BUCKET ?? "",
    region: process.env.STORAGE_REGION ?? "auto",
    accessKeyId: process.env.STORAGE_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY ?? "",
    publicBaseUrl: process.env.STORAGE_PUBLIC_BASE_URL ?? "",
    keyPrefix: process.env.STORAGE_KEY_PREFIX ?? "",
    forcePathStyle: process.env.STORAGE_FORCE_PATH_STYLE === "1",
    httpAuthorization: process.env.STORAGE_HTTP_AUTHORIZATION ?? "",
  },
  agent: {
    enabled: process.env.AGENT_ENABLED === "1",
    token: process.env.AGENT_TOKEN ?? "",
    allowDestructive: process.env.AGENT_ALLOW_DESTRUCTIVE === "1",
  },
};

export function normalizeDriver(value: unknown): StorageDriver {
  return value === "s3" || value === "http" || value === "local"
    ? value
    : "local";
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asBool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

/**
 * Merge an untrusted request body over the current settings. Unknown keys are
 * dropped, every field is coerced, and an empty secret means "keep the one
 * already stored" so the UI never has to round-trip the password.
 */
export function mergeSettings(
  current: AppSettings,
  patch: unknown,
): AppSettings {
  const body = (patch ?? {}) as {
    storage?: Record<string, unknown>;
    agent?: Record<string, unknown>;
  };
  const s = body.storage ?? {};
  const a = body.agent ?? {};

  const next: AppSettings = {
    storage: {
      driver: normalizeDriver(s.driver ?? current.storage.driver),
      endpoint: asString(s.endpoint, current.storage.endpoint).trim(),
      bucket: asString(s.bucket, current.storage.bucket).trim(),
      region:
        asString(s.region, current.storage.region).trim() ||
        current.storage.region,
      accessKeyId: asString(
        s.accessKeyId,
        current.storage.accessKeyId,
      ).trim(),
      secretAccessKey:
        typeof s.secretAccessKey === "string" && s.secretAccessKey.length > 0
          ? s.secretAccessKey
          : current.storage.secretAccessKey,
      publicBaseUrl: asString(
        s.publicBaseUrl,
        current.storage.publicBaseUrl,
      ).trim(),
      keyPrefix: asString(s.keyPrefix, current.storage.keyPrefix).trim(),
      forcePathStyle: asBool(
        s.forcePathStyle,
        current.storage.forcePathStyle,
      ),
      httpAuthorization:
        typeof s.httpAuthorization === "string" &&
        s.httpAuthorization.length > 0
          ? s.httpAuthorization
          : current.storage.httpAuthorization,
    },
    agent: {
      enabled: asBool(a.enabled, current.agent.enabled),
      token: current.agent.token,
      allowDestructive: asBool(
        a.allowDestructive,
        current.agent.allowDestructive,
      ),
    },
  };

  // The token is required by every mutating agent endpoint; a hand-edited
  // settings file could omit it, so make sure one always exists.
  if (!next.agent.token) next.agent.token = generateAgentToken();
  return next;
}

export function generateAgentToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

/**
 * Human-readable problems with the current storage config. Returned by both
 * `GET /api/settings` (so the UI can flag it up front) and the storage
 * driver's own put() path.
 */
export function validateStorage(settings: StorageSettings): string[] {
  if (settings.driver === "local") return [];
  const errors: string[] = [];
  if (!settings.endpoint) errors.push("Endpoint URL is required.");
  if (settings.driver === "s3") {
    if (!settings.bucket) errors.push("Bucket is required.");
    if (!settings.region) errors.push("Region is required.");
    if (!settings.accessKeyId) errors.push("Access key ID is required.");
    if (!settings.secretAccessKey) errors.push("Secret access key is required.");
  }
  if (settings.endpoint && !/^https?:\/\//i.test(settings.endpoint)) {
    errors.push("Endpoint must start with http:// or https://.");
  }
  if (
    settings.publicBaseUrl &&
    !/^https?:\/\//i.test(settings.publicBaseUrl)
  ) {
    errors.push("Public base URL must start with http:// or https://.");
  }
  return errors;
}

export function redactSettings(
  settings: AppSettings,
  settingsFile: string,
): RedactedSettings {
  const { secretAccessKey, httpAuthorization, ...rest } = settings.storage;
  return {
    storage: {
      ...rest,
      hasSecretAccessKey: secretAccessKey.length > 0,
      hasHttpAuthorization: httpAuthorization.length > 0,
    },
    agent: { ...settings.agent },
    settingsFile,
  };
}

export interface SettingsStore {
  get: () => AppSettings;
  set: (next: AppSettings) => AppSettings;
  redacted: () => RedactedSettings;
  file: string;
  errors: string[];
}

/**
 * Load settings from disk (creating the file with sane defaults on first
 * run). The returned store always hands back the same live object, so the
 * storage + agent routers observe changes immediately after a PUT.
 */
export function createSettingsStore(file: string): SettingsStore {
  const settingsFile = path.resolve(file);
  let current: AppSettings;

  const read = (): AppSettings | null => {
    try {
      if (!fs.existsSync(settingsFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      const merged = mergeSettings(DEFAULT_SETTINGS, parsed);
      return merged;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        `[settings] could not read ${settingsFile}, using defaults:`,
        (err as Error).message,
      );
      return null;
    }
  };

  const persist = (next: AppSettings) => {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2), {
      mode: 0o600,
    });
  };

  current = read() ?? mergeSettings(DEFAULT_SETTINGS, {});
  if (!current.agent.token) current.agent.token = generateAgentToken();
  persist(current);

  return {
    file: settingsFile,
    get: () => current,
    set: (next) => {
      current = next;
      persist(current);
      return current;
    },
    redacted: () => redactSettings(current, settingsFile),
    get errors() {
      return validateStorage(current.storage);
    },
  };
}
