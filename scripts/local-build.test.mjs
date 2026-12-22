import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import * as policy from "../packages/client/src/fork-policy.ts";
import { resolvePaseoHome } from "../packages/server/src/server/paseo-home.ts";
import { DEFAULT_DAEMON_LISTEN } from "../packages/server/src/server/daemon-config-layout.ts";

// Runs before npm ci. Keep this independent of workspace builds and native dependencies.
const packages = fileURLToPath(new URL("../packages/", import.meta.url));
const read = (file) => readFileSync(join(packages, file), "utf8");

test("desktop and CLI cannot replace an upstream installation", () => {
  const builder = read("desktop/electron-builder.yml");
  assert.match(builder, /^appId: local\.paseo\.desktop$/m);
  assert.match(builder, /^productName: Paseo Local$/m);
  assert.match(builder, /^publish: null$/m);
  assert.doesNotMatch(builder, /^\s*- paseo$/m);
  assert.deepEqual(JSON.parse(read("cli/package.json")).bin, { "paseo-local": "bin/paseo" });
  assert.equal(resolvePaseoHome({}), join(homedir(), ".paseo-local"));
  assert.equal(resolvePaseoHome({ PASEO_HOME: "  " }), join(homedir(), ".paseo-local"));
  assert.equal(DEFAULT_DAEMON_LISTEN, "127.0.0.1:6768");
  assert.match(read("server/src/server/persisted-config.ts"), /listen: DEFAULT_DAEMON_LISTEN/);
  assert.match(read("desktop/src/app-scheme.ts"), /APP_SCHEME = "paseo-local"/);
  assert.match(
    read("app/src/runtime/host-runtime.ts"),
    /LOCALHOST_FALLBACK_ENDPOINT = "localhost:6768"/,
  );
});

test("upstream integrations stay disconnected at runtime entry points", () => {
  assert.equal(policy.allowRemoteAccess(), false);
  assert.equal(policy.allowUpstreamUpdates(), false);
  assert.equal(policy.allowAgentVoice(), false);
  assert.equal(policy.allowBrowserAutomation(), false);
  for (const host of ["0.0.0.0", "::", "relay.paseo.sh", "127.0.0.1.example.org", "192.168.1.1"]) {
    assert.equal(policy.isLocalDaemonHost(host), false, host);
  }
  assert.doesNotMatch(read("desktop/src/main.ts"), /registerBrowserAutomationIpc/);
  assert.doesNotMatch(
    read("server/src/server/speech/speech-runtime.ts"),
    /providers\/openai|startBackgroundDownload/,
  );
  assert.doesNotMatch(read("cli/src/cli.ts"), /name: "(?:pair|hub|access)"/);
  assert.doesNotMatch(read("cli/src/commands/daemon/index.ts"), /name: "pair"/);
});

test("no analytics SDK, outbound crash reporter or additional update feed", () => {
  const blocked =
    /@sentry\/|@opentelemetry\/|@segment\/analytics|posthog[-.]|plausible\.io|googletagmanager\.com|crashReporter\.start\s*\(|navigator\.sendBeacon\s*\(|checkForUpdatesAndNotify\s*\(/i;
  const findings = [];
  for (const workspace of ["app", "client", "cli", "server", "desktop", "website"]) {
    const root = join(workspace, "src");
    const files = readdirSync(join(packages, root), { recursive: true })
      .filter((name) => /\.[cm]?[jt]sx?$/.test(name) && !/\.(test|spec|gen)\./.test(name))
      .map((name) => join(root, name));
    files.push(join(workspace, "package.json"));
    for (const file of files) {
      const source = read(file);
      if (blocked.test(source)) findings.push(file);
      if (
        file !== join("desktop", "src", "features", "auto-updater.ts") &&
        /autoUpdater\.checkForUpdates\s*\(/.test(source)
      )
        findings.push(file);
    }
  }
  assert.deepEqual(findings, [], "Review outbound integrations introduced by this sync");
});
