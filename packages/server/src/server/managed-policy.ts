import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import {
  PluginRegistryArtifactSchema,
  PluginRegistryIdSchema,
} from "@getpaseo/protocol/plugin-registry";
import { PluginIdSchema } from "@getpaseo/protocol/plugin-config";

const text = z.string().trim().min(1);
const absolute = text.refine((value) => path.isAbsolute(value), "Expected an absolute path");
const https = z.url({ protocol: /^https$/ }).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.hash && !url.search;
}, "Expected HTTPS without credentials, query or fragment");
const provider = z.strictObject({
  command: z.tuple([absolute], z.string()).optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).optional(),
  models: z
    .array(text.refine((id) => id !== "default", "Specify a concrete model ID"))
    .min(1)
    .refine((models) => new Set(models).size === models.length, "Duplicate model ID")
    .optional(),
});
const mcpServer = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("stdio"),
    command: absolute,
    args: z.array(z.string()).optional(),
  }),
  z.strictObject({ type: z.literal("http"), url: https }),
  z.strictObject({ type: z.literal("sse"), url: https }),
]);
const npmArtifact = PluginRegistryArtifactSchema.options[0];
const plugin = z.union([
  z.strictObject({ builtin: z.literal(true) }),
  z.strictObject({ directory: absolute }),
  z.strictObject({
    listing: PluginRegistryIdSchema,
    package: npmArtifact.shape.package,
    version: npmArtifact.shape.version,
  }),
]);
const policySchema = z
  .strictObject({
    version: z.literal(1),
    organization: text.optional(),
    reason: text.optional(),
    providers: z
      .record(
        z
          .string()
          .refine((id) => BUILTIN_PROVIDER_IDS.includes(id), "Expected a built-in provider"),
        provider,
      )
      .optional(),
    mcpServers: z.array(mcpServer).optional(),
    plugins: z.record(PluginIdSchema, plugin).optional(),
    pluginRegistry: https.transform((url) => url.replace(/\/+$/, "")).optional(),
  })
  .superRefine((policy, ctx) => {
    if (policy.pluginRegistry && !policy.plugins)
      ctx.addIssue({
        code: "custom",
        path: ["plugins"],
        message: "List approved plugins for this registry",
      });
    const listings = new Set<string>();
    for (const [id, rule] of Object.entries(policy.plugins ?? {})) {
      if (!("listing" in rule)) continue;
      if (!policy.pluginRegistry || listings.has(rule.listing))
        ctx.addIssue({
          code: "custom",
          path: ["plugins", id],
          message: "Set pluginRegistry and use each listing once",
        });
      listings.add(rule.listing);
    }
  });

export type Policy = z.infer<typeof policySchema>;
export interface ManagedPolicy {
  source: string;
  fingerprint: string;
  rules: Policy;
}

export function parseManagedPolicy(json: string, source: string): ManagedPolicy {
  let document: unknown;
  try {
    document = JSON.parse(json);
  } catch {
    throw new Error(source + " contains invalid policy JSON");
  }
  const parsed = policySchema.safeParse(document);
  if (!parsed.success)
    throw new Error(source + " — invalid policy\n" + z.prettifyError(parsed.error));
  return {
    source,
    fingerprint: createHash("sha256").update(json).digest("hex"),
    rules: parsed.data,
  };
}

// Sent to clients. Keep commands, environment values and MCP destinations off the wire.
export function policySummary(policy: ManagedPolicy | null) {
  if (!policy) return null;
  const { source, fingerprint, rules } = policy;
  return {
    source,
    fingerprint,
    version: rules.version,
    organization: rules.organization,
    reason: rules.reason,
    providers: rules.providers && Object.keys(rules.providers),
    models:
      rules.providers &&
      Object.fromEntries(
        Object.entries(rules.providers).flatMap(([id, rule]) =>
          rule.models ? [[id, rule.models] as const] : [],
        ),
      ),
    plugins: rules.plugins && Object.keys(rules.plugins),
    mcpServers: rules.mcpServers?.length,
    pluginRegistry: rules.pluginRegistry,
  };
}

const mdm = "/Library/Managed Preferences/local.paseo.desktop.policy.plist";

export function policySources(platform: NodeJS.Platform): string[] {
  switch (platform) {
    case "darwin":
      return [mdm, "/Library/Application Support/Paseo Local/policy.json"];
    case "win32":
      return ["C:\\Program Files\\Paseo Local\\policy.json"];
    case "linux":
      return ["/etc/paseo-local/policy.json"];
    default:
      return [];
  }
}

function readPolicy(source: string): ManagedPolicy | null {
  const items: string[] = [];
  // Never follow a redirected directory, even when its target file is owned by root.
  for (let item = source; item !== path.dirname(item); item = path.dirname(item)) {
    items.unshift(item);
  }
  for (const item of items) {
    const stat = lstatSync(item, { throwIfNoEntry: false });
    if (!stat) return null;
    if (item === source && !stat.isFile())
      throw new Error("Policy must be a regular file: " + source);
    if (
      stat.isSymbolicLink() ||
      (process.platform !== "win32" &&
        (stat.uid !== 0 ||
          (stat.mode & (process.platform === "darwin" && stat.gid === 80 ? 0o002 : 0o022)) !== 0))
    ) {
      throw new Error(
        "Unsafe policy location " +
          item +
          ". Use an administrator-owned path without links or group/world write access.",
      );
    }
  }
  return readPolicyDocument(source);
}

// Validation reads a candidate without requiring it to be installed in a protected directory.
export function readPolicyDocument(source: string): ManagedPolicy {
  const json =
    process.platform === "darwin" && source.endsWith(".plist")
      ? execFileSync(
          "/usr/bin/plutil",
          ["-extract", "ManagedPolicy", "raw", "-expect", "string", "-n", "-o", "-", source],
          { encoding: "utf8", timeout: 5000 },
        )
      : readFileSync(source, "utf8");
  return parseManagedPolicy(json, source);
}

// A process uses one snapshot for both authorization and diagnostics. Reloading user
// preferences must never change policy halfway through an install or a launch.
let snapshot: ManagedPolicy | null | undefined;
export function getManagedPolicy(): ManagedPolicy | null {
  if (snapshot !== undefined) return snapshot;
  for (const source of policySources(process.platform)) {
    const policy = readPolicy(source);
    if (policy) {
      snapshot = policy;
      return policy;
    }
  }
  snapshot = null;
  return null;
}
