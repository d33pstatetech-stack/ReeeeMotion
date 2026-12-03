/**
 * Typed client for the server's settings + agent APIs.
 *
 * Storage credentials never come back from the server: it returns
 * `hasSecretAccessKey` / `hasHttpAuthorization` flags instead, and an empty
 * secret in a PUT means "keep the stored one".
 */
import { API_BASE } from "./api";

export type StorageDriver = "local" | "s3" | "http";

export interface StorageSettingsView {
  driver: StorageDriver;
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  publicBaseUrl: string;
  keyPrefix: string;
  forcePathStyle: boolean;
  hasSecretAccessKey: boolean;
  hasHttpAuthorization: boolean;
}

export interface AgentSettingsView {
  enabled: boolean;
  token: string;
  allowDestructive: boolean;
}

export interface SettingsResponse {
  storage: StorageSettingsView;
  agent: AgentSettingsView;
  settingsFile: string;
  errors: string[];
}

export interface SettingsPatch {
  storage?: Partial<StorageSettingsView> & {
    secretAccessKey?: string;
    httpAuthorization?: string;
  };
  agent?: Partial<Pick<AgentSettingsView, "enabled" | "allowDestructive">>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(
      (json as { error?: string }).error ?? `${path} failed (${res.status})`,
    );
  }
  return json as T;
}

export function getSettings(): Promise<SettingsResponse> {
  return request<SettingsResponse>("/api/settings");
}

export function saveSettings(patch: SettingsPatch): Promise<SettingsResponse> {
  return request<SettingsResponse>("/api/settings", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export interface StorageTestResult {
  ok: boolean;
  detail: string;
  driver?: StorageDriver;
  describe?: string;
  url?: string;
  error?: string;
}

export async function testStorage(
  patch: SettingsPatch,
): Promise<StorageTestResult> {
  try {
    const res = await fetch(`${API_BASE}/api/settings/storage/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const json = (await res.json().catch(() => ({}))) as StorageTestResult;
    return {
      ...json,
      ok: res.ok && json.ok !== false,
      detail: json.detail ?? json.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}

export function rotateAgentToken(): Promise<{ token: string }> {
  return request<{ token: string }>("/api/settings/agent/token", {
    method: "POST",
  });
}

export interface AgentStatus {
  enabled: boolean;
  allowDestructive: boolean;
  connectedEditors: number;
  pendingCommands: number;
  editorSessions: Array<{ id: string; connectedAt: string }>;
}

export function getAgentStatus(): Promise<AgentStatus> {
  return request<AgentStatus>("/api/agent/status");
}
