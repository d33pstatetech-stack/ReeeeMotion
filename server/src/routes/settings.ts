/**
 * Settings HTTP API.
 *
 *   GET  /api/settings                -> redacted settings + validation errors
 *   PUT  /api/settings                -> validate + persist
 *   POST /api/settings/storage/test   -> probe the (possibly unsaved) backend
 *   POST /api/settings/agent/token    -> rotate the agent token
 *
 * Secrets are write-only: they are accepted here, persisted to the settings
 * file on this machine, and never echoed back to the browser.
 */
import { Router } from "express";
import {
  generateAgentToken,
  mergeSettings,
  validateStorage,
  type SettingsStore,
} from "../lib/appSettings";
import { createStorageBackend } from "../lib/storage";

export function settingsRouter(options: {
  store: SettingsStore;
  uploadDir: string;
  publicHost: string;
}) {
  const { store, uploadDir, publicHost } = options;
  const router = Router();

  const payload = () => ({
    ...store.redacted(),
    errors: validateStorage(store.get().storage),
  });

  router.get("/", (_req, res) => res.json(payload()));

  router.put("/", (req, res) => {
    const next = mergeSettings(store.get(), req.body);
    const errors = validateStorage(next.storage);
    if (errors.length > 0) {
      return res.status(400).json({ error: errors[0], errors });
    }
    store.set(next);
    return res.json(payload());
  });

  router.post("/storage/test", async (req, res) => {
    // Test the config in the request body when one is supplied, so the UI can
    // validate before saving. Empty secrets fall back to the stored ones.
    const candidate = mergeSettings(store.get(), req.body).storage;
    const errors = validateStorage(candidate);
    if (errors.length > 0) {
      return res.status(400).json({ ok: false, detail: errors[0], errors });
    }
    const backend = createStorageBackend({
      settings: candidate,
      uploadDir,
      publicHost,
    });
    try {
      const result = await backend.probe();
      return res.status(result.ok ? 200 : 400).json({
        ...result,
        driver: backend.driver,
        describe: backend.describe(),
      });
    } catch (err) {
      return res
        .status(400)
        .json({ ok: false, detail: String((err as Error)?.message ?? err) });
    }
  });

  router.post("/agent/token", (_req, res) => {
    const current = store.get();
    const next = {
      ...current,
      agent: { ...current.agent, token: generateAgentToken() },
    };
    store.set(next);
    return res.json({ token: next.agent.token });
  });

  return router;
}
