import { useEffect } from "react";
import { API_BASE } from "../lib/api";
import { getSettings } from "../lib/settingsApi";
import { useAgentStore } from "../store/agentStore";
import { executeAgentCommand } from "../agent/commands";

/**
 * Connects the editor to the local AI-agent bridge when it is enabled.
 *
 * Transport is Server-Sent Events: the server pushes `command` events, the
 * editor executes them against the timeline store and POSTs the result back
 * to the same HTTP request the agent is waiting on. EventSource reconnects on
 * its own, so a server restart heals without a page reload.
 *
 * The token is passed as a query parameter because EventSource cannot send
 * custom headers. The server binds to loopback by default, so the URL never
 * leaves this machine.
 */
export function useAgentBridge() {
  const setSettings = useAgentStore((s) => s.setSettings);
  const setStatus = useAgentStore((s) => s.setStatus);

  // Load the server-side agent config once on mount.
  useEffect(() => {
    let cancelled = false;
    getSettings()
      .then((settings) => {
        if (!cancelled) setSettings(settings.agent);
      })
      .catch((err) => {
        if (!cancelled) {
          setStatus("error", `Could not read settings: ${err.message}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [setSettings, setStatus]);

  // Keep the connection in sync with the settings, including live reconnects
  // after the user flips the switch in the Settings dialog.
  const agent = useAgentStore((s) => s.settings);
  useEffect(() => {
    if (!agent?.enabled || !agent.token) {
      setStatus("off");
      return;
    }

    let closed = false;
    setStatus("connecting");
    const url = `${API_BASE}/api/agent/events?token=${encodeURIComponent(
      agent.token,
    )}`;
    const source = new EventSource(url);

    source.addEventListener("ready", () => {
      if (!closed) setStatus("connected");
    });
    source.addEventListener("command", async (event) => {
      let payload: { id?: string; type?: string; params?: unknown };
      try {
        payload = JSON.parse((event as MessageEvent).data);
      } catch {
        return;
      }
      if (!payload.id || !payload.type) return;
      const outcome = await executeAgentCommand(payload.type, payload.params);
      try {
        await fetch(`${API_BASE}/api/agent/results`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${agent.token}`,
          },
          body: JSON.stringify({
            id: payload.id,
            ok: outcome.ok,
            result: outcome.result,
            error: outcome.error,
          }),
        });
      } catch {
        /* the agent's request will time out; nothing useful to retry here */
      }
    });
    source.onerror = () => {
      if (!closed) {
        setStatus(
          "error",
          "Lost the connection to the local server. Reconnecting…",
        );
      }
    };

    return () => {
      closed = true;
      source.close();
      setStatus("off");
    };
  }, [agent?.enabled, agent?.token, setStatus]);
}
