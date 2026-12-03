#!/usr/bin/env node
/**
 * End-to-end smoke test for the AI-agent bridge.
 *
 * It plays the role of the EDITOR: opens the SSE stream, receives one command,
 * acknowledges it, and checks that the agent's HTTP request resolves with the
 * result. It does NOT need a browser.
 *
 * Usage (with the server already running and the agent enabled):
 *
 *   AGENT_TOKEN=<token> node scripts/agent-smoke.mjs
 *   AGENT_TOKEN=<token> BASE=http://127.0.0.1:3002 node scripts/agent-smoke.mjs
 *
 * Exit code 0 = the whole round trip worked.
 */
const TOKEN = process.env.AGENT_TOKEN;
const BASE = process.env.BASE ?? "http://127.0.0.1:3001";

if (!TOKEN) {
  console.error("AGENT_TOKEN is required (Settings → AI agent).");
  process.exit(2);
}

const auth = {
  Authorization: `Bearer ${TOKEN}`,
  "Content-Type": "application/json",
};
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 15_000);

function fail(message) {
  console.error(`✖ ${message}`);
  clearTimeout(timer);
  process.exit(1);
}

try {
  const sse = await fetch(
    `${BASE}/api/agent/events?token=${encodeURIComponent(TOKEN)}`,
    { signal: controller.signal },
  );
  if (!sse.ok) fail(`SSE connect failed: HTTP ${sse.status}`);
  console.log("✓ editor connected to /api/agent/events");

  const reader = sse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const commandPromise = fetch(`${BASE}/api/agent/commands`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ type: "state.get" }),
    signal: controller.signal,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

  while (!buffer.includes("event: command")) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  const match = buffer.match(/event: command\ndata: (.*)\n\n/);
  if (!match) fail(`no command event received: ${buffer.slice(0, 200)}`);

  const payload = JSON.parse(match[1]);
  console.log(`✓ editor received command "${payload.type}"`);

  const ack = await fetch(`${BASE}/api/agent/results`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      id: payload.id,
      ok: true,
      result: { echoed: payload.type },
    }),
    signal: controller.signal,
  });
  if (!ack.ok) fail(`result ack failed: HTTP ${ack.status}`);

  const outcome = await commandPromise;
  if (outcome.status !== 200 || !outcome.body.ok) {
    fail(`agent request failed: ${outcome.status} ${JSON.stringify(outcome.body)}`);
  }
  console.log(`✓ agent received result: ${JSON.stringify(outcome.body.result)}`);

  await reader.cancel();
  clearTimeout(timer);
  console.log("✓ agent bridge round trip OK");
  process.exit(0);
} catch (err) {
  fail(err?.message ?? String(err));
}
