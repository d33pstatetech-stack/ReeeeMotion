import { create } from "zustand";
import type { AgentSettingsView } from "../lib/settingsApi";

export type AgentConnectionStatus =
  | "off" // bridge disabled in settings
  | "connecting"
  | "connected"
  | "error";

interface AgentStore {
  settings: AgentSettingsView | null;
  status: AgentConnectionStatus;
  lastError: string | null;
  settingsLoaded: boolean;
  setSettings: (settings: AgentSettingsView | null) => void;
  setStatus: (status: AgentConnectionStatus, error?: string | null) => void;
}

export const useAgentStore = create<AgentStore>((set) => ({
  settings: null,
  status: "off",
  lastError: null,
  settingsLoaded: false,
  // Re-reading settings (e.g. every time the Settings dialog opens) must not
  // lie about the live connection: only move to "connecting" when the bridge
  // is enabled and nothing is connected yet. An already-open SSE stream keeps
  // its "connected" / "error" state until the effect actually reconnects.
  setSettings: (settings) =>
    set((state) => ({
      settings,
      settingsLoaded: true,
      status: settings?.enabled
        ? state.status === "off"
          ? "connecting"
          : state.status
        : "off",
    })),
  setStatus: (status, error = null) => set({ status, lastError: error }),
}));
