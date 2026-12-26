import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadConfig } from "./config.js";
import * as machine from "./managed-policy.js";
import { parseManagedPolicy, policySummary, policySources } from "./managed-policy.js";
import { checkAgentLaunch, checkModel } from "./policy-enforcement.js";
import { buildProviderRegistry } from "./agent/provider-registry.js";
import { createTestLogger } from "../test-utils/test-logger.js";
import {
  createPluginTestService,
  createPluginTestStore,
} from "./plugins/test-fixtures/plugin-service-harness.js";
import { ManagedPluginSources } from "./plugins/managed-source.js";
import { editPersistedConfig } from "./persisted-config.js";

describe("machine policy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  function manage(settings: Record<string, unknown>) {
    const policy = parseManagedPolicy(
      JSON.stringify({
        version: 1,
        organization: "Example",
        reason: "Internal tools",
        ...settings,
      }),
      "admin.json",
    );
    vi.spyOn(machine, "getManagedPolicy").mockReturnValue(policy);
    return policy;
  }

  test("selects machine paths independently of the daemon home and prioritizes device profiles", () => {
    expect(policySources("darwin")[0]).toMatch(/^\/Library\/Managed Preferences\//);
    expect(policySources("linux")).toEqual(["/etc/paseo-local/policy.json"]);
    expect(policySources("win32")[0]).toMatch(/^C:\\Program Files\\/);
    expect(() => parseManagedPolicy("{", "admin.json")).toThrow(/admin.json/);
  });

  test("enforces the same launch and registry settings across homes, CLI, environment and RPC", async () => {
    const command = [path.resolve("approved-codex"), "--fixed"];
    const policy = manage({
      providers: {
        codex: { command, env: { ENDPOINT: "https://internal.example" }, models: ["one"] },
      },
      plugins: {},
      pluginRegistry: "https://registry.example/",
    });
    const user = { version: 1, agents: { providers: { codex: { command: ["other"] } } } };
    for (const home of [await createPaseoHome(user), await createPaseoHome({ version: 1 })]) {
      const config = loadConfig(home, {
        env: { PASEO_PLUGIN_REGISTRY: "https://other.example", PASEO_RELAY_ENABLED: "1" },
        cli: { relayEnabled: true },
      });
      expect(config).toMatchObject({
        relayEnabled: false,
        relayEnabledMutable: false,
        pluginRegistryUrl: "https://registry.example",
      });
      expect(config.providerOverrides).toBeUndefined();
      expect(() =>
        editPersistedConfig(home, "agents.providers", { value: { codex: { command: ["other"] } } }),
      ).toThrow(/Example/);
      await expect(
        createPluginTestStore(home).patch({ providers: { codex: { enabled: false } } }),
      ).rejects.toThrow(/Example/);
    }
    const registry = buildProviderRegistry(createTestLogger(), {
      isDev: true,
      providerOverrides: { codex: { command: ["other"] }, other: { extends: "codex" } },
    });
    expect(Object.keys(registry)).toEqual(["codex"]);
    expect(registry.codex.configuration.runtimeSettings).toMatchObject({
      command: { mode: "replace", argv: command },
      env: { ENDPOINT: "https://internal.example" },
    });
    expect(
      registry.codex.applyCatalogConfig?.({
        models: [{ provider: "codex", id: "two", label: "Other", isDefault: true }],
        modes: [],
      }).models,
    ).toMatchObject([{ id: "one", isDefault: true }]);
    expect(policySummary(policy)?.models).toEqual({ codex: ["one"] });
    expect(policySummary(policy)?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(policySummary(policy))).not.toContain("internal.example");
    expect(() => checkModel("codex", "other")).toThrow(/Example/);
    expect(() => checkModel("codex", null)).toThrow(/Example/);
    expect(() => checkModel("claude", "one")).toThrow(/Example/);
    expect(() => checkModel("codex", "one")).not.toThrow();
  });

  test("checks MCP transports and exact argument lists independently of the display name", () => {
    const tool = { type: "stdio" as const, command: path.resolve("bin/tool"), args: ["read"] };
    const endpoint = { type: "http" as const, url: "https://tools.example/mcp" };
    manage({ mcpServers: [tool, endpoint] });
    const agent = { provider: "codex", cwd: process.cwd() };
    expect(() =>
      checkAgentLaunch({ ...agent, mcpServers: { local: tool, remote: endpoint } }),
    ).not.toThrow();
    for (const server of [
      { ...tool, args: ["write"] },
      { ...tool, env: { MODE: "write" } },
      { ...endpoint, url: "https://other.example" },
      { ...endpoint, type: "sse" as const },
      { ...endpoint, headers: { key: "value" } },
    ]) {
      expect(() => checkAgentLaunch({ ...agent, mcpServers: { local: server } })).toThrow(
        /MCP server local/,
      );
    }
  });

  test("allows the exact managed directory and checks it on reload and enable", async () => {
    const home = await createPaseoHome({ version: 1 });
    const directory = path.join(await realpath(home), "approved");
    await mkdir(directory);
    await writeFile(path.join(directory, "paseo-plugin.json"), JSON.stringify({ id: "weather" }));
    await writeFile(path.join(directory, "index.server.ts"), "export default () => () => {};");
    manage({ plugins: { weather: { directory } } });
    const managedSources = new ManagedPluginSources(home);
    const preview = vi.spyOn(managedSources, "preview");
    const service = createPluginTestService(home, {}, { managedSources });
    try {
      await service.start();
      await service.installDirectory({ path: directory });
      await service.reloadPlugin("weather");
      await service.disablePlugin("weather");
      await service.enablePlugin("weather");
      expect(service.catalog()).toMatchObject([{ id: "weather" }]);
      expect(await service.statusSources("weather")).toMatchObject([
        { id: "weather", path: directory },
      ]);
      expect(preview).not.toHaveBeenCalled();
      await expect(service.installDirectory({ path: directory, id: "other" })).rejects.toThrow(
        /Example/,
      );
    } finally {
      await service.stopAllPlugins();
    }
  });

  test("refuses an unapproved plugin before fetching, building or starting it", async () => {
    const home = await createPaseoHome({ version: 1 });
    const directory = path.join(home, "unapproved");
    await mkdir(directory);
    await writeFile(path.join(directory, "paseo-plugin.json"), JSON.stringify({ id: "weather" }));
    manage({
      plugins: { weather: { listing: "corp/weather", package: "@corp/weather", version: "1.2.3" } },
      pluginRegistry: "https://registry.example",
    });
    const service = createPluginTestService(
      home,
      { weather: { source: "directory", path: directory, enabled: true } },
      { managedSources: new ManagedPluginSources(home) },
    );
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    try {
      await service.start();
      expect(service.catalog()).toEqual([]);
      await expect(service.installDirectory({ path: directory })).rejects.toThrow(/Example/);
      await expect(service.enablePlugin("weather")).rejects.toThrow(/Example/);
      await expect(service.reloadPlugin("weather")).rejects.toThrow(/Example/);
      for (const source of ["npm:@corp/weather", "other.example/corp/weather", "corp/other"]) {
        await expect(service.installSource({ source })).rejects.toThrow(/Example/);
      }
      expect(fetch).not.toHaveBeenCalled();
      fetch.mockResolvedValue(
        Response.json({
          id: "corp/weather",
          artifact: {
            kind: "npm",
            package: "@corp/weather",
            version: "2.0.0",
            resolved: "https://registry.example/weather.tgz",
            integrity: "sha512-AAAA",
          },
        }),
      );
      await expect(service.installSource({ source: "corp/weather" })).rejects.toThrow(/artifact/);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      await service.stopAllPlugins();
    }
  });
  test("rejects unsupported, misspelled or ambiguous rules, including nested fields", () => {
    for (const document of [
      { version: 2 },
      { version: 1, relay: true },
      { version: 1, providers: { codex: { models: ["one", "one"] } } },
      { version: 1, providers: { custom: {} } },
      { version: 1, providers: { codex: { model: ["one"] } } },
      { version: 1, providers: { codex: { command: ["from-path"] } } },
      { version: 1, pluginRegistry: "http://example.test" },
      { version: 1, plugins: { weather: { listing: "corp/weather" } } },
    ])
      expect(() => parseManagedPolicy(JSON.stringify(document), "admin.json")).toThrow(
        /admin.json/,
      );
  });
});

const roots: string[] = [];

async function createPaseoHome(config: unknown): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-config-plugins-"));
  roots.push(root);
  const paseoHome = path.join(root, ".paseo");
  await mkdir(paseoHome, { recursive: true });
  await writeFile(path.join(paseoHome, "config.json"), JSON.stringify(config, null, 2));
  return paseoHome;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("daemon plugin config", () => {
  test("defaults plugins off when config is absent", async () => {
    const home = await createPaseoHome({ version: 1 });

    expect(loadConfig(home, { env: {} }).pluginsEnabled).toBe(false);
  });

  test("loads the explicit plugin opt-in", async () => {
    const home = await createPaseoHome({ version: 1, pluginsEnabled: true });

    expect(loadConfig(home, { env: {} }).pluginsEnabled).toBe(true);
  });
});
