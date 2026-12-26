import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import { getManagedPolicy } from "./managed-policy.js";

export function denied(setting: string): Error {
  const policy = getManagedPolicy();
  return new Error(
    [
      setting + " is restricted by " + (policy?.rules.organization ?? "administrator policy"),
      policy?.source,
      policy?.rules.reason,
    ]
      .filter(Boolean)
      .join(" — "),
  );
}

export function managedProvider(id: string) {
  const providers = getManagedPolicy()?.rules.providers;
  if (providers === undefined) return undefined;
  if (!Object.hasOwn(providers, id)) throw denied("Provider " + id);
  return providers[id];
}

export function checkModel(id: string, model: string | null | undefined): void {
  const models = managedProvider(id)?.models;
  if (models && (!model || !models.includes(model)))
    throw denied("Model " + (model ?? "default") + " for " + id);
}

export function checkAgentLaunch(config: AgentSessionConfig): void {
  checkModel(config.provider, config.model);
  if (managedProvider(config.provider) && Object.keys(config.providerOptions ?? {}).length)
    throw denied("Provider options");
  const approved = getManagedPolicy()?.rules.mcpServers;
  if (!approved) return;
  for (const [name, server] of Object.entries(config.mcpServers ?? {})) {
    const allowed = approved.some((rule) => {
      if (rule.type !== server.type) return false;
      if (rule.type === "stdio" && server.type === "stdio")
        return (
          server.command === rule.command &&
          !Object.keys(server.env ?? {}).length &&
          JSON.stringify(server.args ?? []) === JSON.stringify(rule.args ?? [])
        );
      return (
        rule.type !== "stdio" &&
        server.type !== "stdio" &&
        server.url === rule.url &&
        !Object.keys(server.headers ?? {}).length
      );
    });
    if (!allowed) throw denied("MCP server " + name);
  }
}
