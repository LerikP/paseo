import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createPaseoDaemon, loadConfig } from "@getpaseo/server";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import pino from "pino";

test(
  "the packaged daemon stays healthy after OpenCode SSE cancellation",
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "paseo-local-smoke-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const config = loadConfig(home, {
      env: {},
      cli: { listen: "127.0.0.1:0", webUiEnabled: true, relayEnabled: false, mcpEnabled: false },
    });
    const daemon = await createPaseoDaemon(config, pino({ level: "warn" }));
    try {
      await daemon.start();
      const target = daemon.getListenTarget();
      assert.equal(target.type, "tcp");
      const url = `http://127.0.0.1:${target.port}`;
      const page = await fetch(url);
      assert.equal(page.status, 200);
      assert.match(page.headers.get("content-type"), /text\/html/);
      await page.body.cancel();

      await cancelFailedStream(url);

      const health = await fetch(`${url}/api/health`);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).status, "ok");
    } finally {
      await daemon.stop();
    }
  },
);

async function cancelFailedStream(url) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const client = createOpencodeClient({
    baseUrl: url,
    fetch: async () => new Response(readable, { headers: { "Content-Type": "text/event-stream" } }),
  });
  const abort = new AbortController();
  const errors = [];
  const { stream } = await client.global.event({
    signal: abort.signal,
    sseMaxRetryAttempts: 0,
    onSseError: (error) => errors.push(error),
  });
  const connected = { payload: { type: "server.connected" } };
  const first = stream.next();
  await writer.write(new TextEncoder().encode(`data: ${JSON.stringify(connected)}\n\n`));
  assert.deepEqual(await first, { done: false, value: connected });

  // Keep the generator suspended at yield while the decoder receives the transport error.
  // Cancelling that failed reader rejects independently of the next read.
  const failure = new Error("OpenCode transport closed before abort");
  await writer.abort(failure);
  await setImmediate();
  abort.abort();
  assert.equal((await stream.next()).done, true);
  assert.deepEqual(errors, [failure]);
  await setImmediate();
}
