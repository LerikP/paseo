import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type {
  PluginHookAgent,
  PluginNotificationSendResult,
  TunnelEvent,
  TunnelProviderStatus,
  TunnelTarget,
} from "@getpaseo/plugin/server";
import { UsageScopeSchema, type UsageScope } from "@getpaseo/plugin/server/usage";
import type {
  ProviderCatalogOptions,
  ProviderCatalogRefreshMode,
  ProviderConnectRequest,
  ProviderEvent,
  ProviderInput,
  ProviderInstallationLaunch,
  ProviderStatusRequest,
  ProviderUpdateReport,
} from "@getpaseo/plugin/server/provider";
import {
  ProviderCatalogRefreshModeSchema,
  ProviderClientInfoSchema,
  ProviderUpdateReportSchema,
  ProviderEventSchema,
  ProviderInputSchema,
  ProviderLaunchSchema,
} from "@getpaseo/plugin/server/provider";
import { z } from "zod";
import {
  ForgeReviewActionSchema,
  ForgeMergeMethodSchema,
  BranchSuggestionsRequestSchema,
  DiffSubscribeRequestSchema,
} from "@getpaseo/protocol/messages";

export const ForgeRegistrationSchema = z.object({
  actions: z.array(
    z.enum([
      "create",
      "createDraft",
      "getCheckDetails",
      "publish",
      "merge",
      "enableAutoMerge",
      "disableAutoMerge",
      "listThreads",
      "comment",
      "reply",
      "resolve",
    ]),
  ),
  mergeMethods: z.array(ForgeMergeMethodSchema).optional(),
  autoMergeMethods: z.array(ForgeMergeMethodSchema).optional(),
});
export type ForgeRegistration = z.infer<typeof ForgeRegistrationSchema>;
const forgeTarget = z.object({ cwd: z.string(), prNumber: z.number().int().positive() });
const ForgeInvocationSchema = z.discriminatedUnion("operation", [
  forgeTarget.extend({ operation: z.literal("apply"), action: ForgeReviewActionSchema }),
  forgeTarget.extend({ operation: z.literal("threads"), cursor: z.string().optional() }),
  forgeTarget.extend({ operation: z.literal("details"), checkRunId: z.number().int().positive() }),
  z.object({ operation: z.literal("status"), cwd: z.string(), head: z.string() }),
  z.object({
    operation: z.literal("create"),
    draft: z.boolean().optional(),
    cwd: z.string(),
    head: z.string(),
    base: z.string(),
    title: z.string(),
    body: z.string().optional(),
  }),
]);
export type ForgeInvocation = z.infer<typeof ForgeInvocationSchema>;

export const WorkingCopyProjectSchema = z.object({ projectRoot: z.string().min(1) });
export const WorkingCopyInspectionSchema = z.union([
  z.enum(["connected", "disconnected", "missing"]).transform((state) => ({ state })),
  WorkingCopyProjectSchema.extend({ state: z.enum(["connected", "disconnected"]) }),
]);

export const WorkingCopyInvocationSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("createWorkingCopy"),
    options: z.object({
      path: z.string(),
      sourceProjectDirectory: z.string().optional(),
      branch: z.string(),
      baseRef: z.string().optional(),
      untrusted: z.boolean(),
    }),
  }),
  z.object({
    operation: z.enum(["deleteWorkingCopy", "reconnectWorkingCopy", "workingCopyState"]),
    path: z.string(),
  }),
]);
export type WorkingCopyInvocation = z.infer<typeof WorkingCopyInvocationSchema>;

export const VcsInvocationSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("diff"),
    comparison: DiffSubscribeRequestSchema.omit({ type: true, requestId: true, cwd: true }),
  }),
  z.object({
    operation: z.literal("commit"),
    options: z.object({ message: z.string(), addAll: z.boolean() }),
  }),
  z.object({ operation: z.literal("discard"), paths: z.array(z.string()) }),
  z.object({
    operation: z.literal("setStaged"),
    paths: z.array(z.string()).min(1),
    staged: z.boolean(),
  }),
  ...WorkingCopyInvocationSchema.options,
  z.object({ operation: z.literal("push") }),
  z.object({ operation: z.literal("pull") }),
  z.object({ operation: z.literal("switchBranch"), branch: z.string() }),
  z.object({ operation: z.literal("renameBranch"), branch: z.string() }),
  z.object({ operation: z.literal("commitFile"), revision: z.string(), path: z.string() }),
  z.object({ operation: z.literal("detect"), projectRoot: z.string().optional() }),
  z.object({ operation: z.literal("status") }),
  z.object({ operation: z.literal("history") }),
  z.object({
    operation: z.literal("branches"),
    options: BranchSuggestionsRequestSchema.pick({ query: true, limit: true, refMode: true }),
  }),
]);
export type VcsInvocation = z.infer<typeof VcsInvocationSchema>;

export function isWorkingCopyInvocation(request: VcsInvocation): request is WorkingCopyInvocation {
  return (
    request.operation === "createWorkingCopy" ||
    request.operation === "deleteWorkingCopy" ||
    request.operation === "reconnectWorkingCopy" ||
    request.operation === "workingCopyState"
  );
}

export interface PluginProviderMetadata {
  requiresConfiguration?: boolean;
  catalogRefresh?: ProviderCatalogRefreshMode;
  hasCatalogCacheKey?: boolean;
  hasStatus?: boolean;
  installation?: PluginProviderInstallationMetadata;
  command?: readonly [string, ...string[]];
  launchWrap?: boolean;
  id: string;
  label: string;
  description?: string;
  iconPath?: string;
  docsUrl?: string;
}

export interface PluginProviderInstallationMetadata {
  installUrl?: string;
  updateUrl?: string;
  hasInspect: boolean;
  hasCheckForUpdates: boolean;
  hasUpdate?: boolean;
}

export interface PluginUsageSourceMetadata {
  id: string;
  label: string;
  provider?: string;
  providers?: string[];
  icon?: string;
  refresh?: "automatic" | "manual";
  cacheTtlMs?: number;
}

export interface PluginWorktreeManagerCapabilities {
  hasRemove: boolean;
  hasRestore: boolean;
}

export interface PluginTunnelProviderMetadata {
  id: string;
  label: string;
  description?: string;
  docsUrl?: string;
}

export const TunnelTargetSchema: z.ZodType<TunnelTarget> = z
  .object({
    id: z.string().min(1),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    label: z.string().optional(),
    slug: z.string().optional(),
  })
  .strip();

export const TunnelProviderStatusSchema: z.ZodType<TunnelProviderStatus> = z.discriminatedUnion(
  "status",
  [
    z
      .object({
        status: z.literal("available"),
        detail: z.string().optional(),
      })
      .strip(),
    z
      .object({
        status: z.literal("unavailable"),
        reason: z.string().min(1),
        installUrl: z.string().optional(),
        fixHint: z.string().optional(),
      })
      .strip(),
  ],
);

export const TunnelEventSchema: z.ZodType<TunnelEvent> = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("connecting"),
      detail: z.string().optional(),
    })
    .strip(),
  z
    .object({
      type: z.literal("ready"),
      url: z.string().min(1),
      stability: z.enum(["ephemeral", "stable"]).optional(),
      detail: z.string().optional(),
    })
    .strip(),
  z
    .object({
      type: z.literal("reconnecting"),
      reason: z.string().optional(),
    })
    .strip(),
  z
    .object({
      type: z.literal("error"),
      message: z.string().min(1),
      recoverable: z.boolean().optional(),
    })
    .strip(),
  z
    .object({
      type: z.literal("closed"),
      reason: z.string().optional(),
    })
    .strip(),
]);

export type PluginProcessRequest =
  | { type: "tool.call"; requestId: string; agent: PluginHookAgent; name: string; input: unknown }
  | { type: "tool.cancel"; requestId: string }
  | { type: "tools.detach"; agentId: string }
  | {
      type: "provider.status";
      requestId: string;
      providerId: string;
      request: ProviderStatusRequest;
    }
  | {
      type: "provider.installation.inspect" | "provider.installation.update";
      requestId: string;
      providerId: string;
      request: { launch?: ProviderInstallationLaunch };
    }
  | {
      type: "provider.installation.check_updates";
      requestId: string;
      providerId: string;
      request: { launch?: ProviderInstallationLaunch; installedVersion?: string };
    }
  | { type: "provider.installation.cancel"; requestId: string }
  | {
      type: "initialize";
      pluginId: string;
      bundle: string;
      appVersion: string;
      pluginDirectory: string;
      settingsDirectory?: string;
    }
  | {
      type: "provider.catalog_key";
      requestId: string;
      providerId: string;
      options: ProviderCatalogOptions;
    }
  | { type: "hook"; requestId: string; name: string; input: unknown }
  | { type: "hook.cancel"; requestId: string }
  | { type: "worktree.create"; requestId: string; request: unknown }
  | { type: "worktree.remove"; requestId: string; request: unknown }
  | { type: "worktree.restore"; requestId: string; request: unknown }
  | { type: "worktree.cancel"; requestId: string }
  | { type: "forge.invoke"; requestId: string; request: ForgeInvocation }
  | { type: "vcs.invoke"; requestId: string; cwd: string; request: VcsInvocation }
  | { type: "tunnel.status"; requestId: string; providerId: string }
  | { type: "tunnel.status.cancel"; requestId: string }
  | { type: "tunnel.open"; exposureId: string; providerId: string; target: TunnelTarget }
  | { type: "tunnel.close"; exposureId: string }
  | { type: "usage.fetch"; requestId: string; sourceId: string; input: unknown }
  | { type: "usage.discover"; requestId: string; sourceId: string; scope: UsageScope }
  | { type: "invoke"; requestId: string; method: string; input: unknown }
  | {
      type: "subscribe";
      requestId: string;
      subscriptionId: string;
      method: string;
      input: unknown;
    }
  | { type: "unsubscribe"; subscriptionId: string }
  | {
      type: "provider.connect";
      providerId: string;
      connectionId: string;
      request: ProviderConnectRequest;
    }
  | {
      type: "provider.send";
      connectionId: string;
      acceptanceId: string;
      input: ProviderInput;
    }
  | { type: "provider.close"; connectionId: string }
  | { type: "notification.result"; requestId: string; result: PluginNotificationSendResult }
  | { type: "notification.error"; requestId: string; error: string }
  | { type: "shutdown" }
  | { type: "paseo_frame"; data: string | Uint8Array; isBinary: boolean }
  | { type: "paseo_close" };

export type PluginProcessMessage =
  | { type: "vcs.changed"; root: string }
  | { type: "settings.changed"; settingsId: string }
  | { type: "hooks.changed"; hooks: string[] }
  | {
      type: "worktree_manager.changed";
      worktreeManager: PluginWorktreeManagerCapabilities | null;
    }
  | {
      type: "tunnel_providers.changed";
      tunnelProviders: PluginTunnelProviderMetadata[];
    }
  | {
      type: "ready";
      methods: string[];
      subscriptions?: string[];
      providers: PluginProviderMetadata[];
      usageSources?: PluginUsageSourceMetadata[];
      forge?: ForgeRegistration;
      hasVcsProvider?: boolean;
      hooks?: string[];
      worktreeManager?: PluginWorktreeManagerCapabilities | null;
      tunnelProviders?: PluginTunnelProviderMetadata[];
    }
  | { type: "tunnel.event"; exposureId: string; event: TunnelEvent }
  | { type: "tunnel.closed"; exposureId: string; error?: string }
  | { type: "result"; requestId: string; output: unknown }
  | { type: "error"; requestId: string; error: string }
  | { type: "provider.installation.report"; requestId: string; report: ProviderUpdateReport }
  | { type: "fatal"; error: string }
  | { type: "subscription.event"; subscriptionId: string; event: unknown }
  | { type: "subscription.closed"; subscriptionId: string; error?: string }
  | {
      type: "provider.connected";
      connectionId: string;
      version: number;
      capabilities: readonly string[];
    }
  | { type: "provider.connect_failed"; connectionId: string; error: string }
  | { type: "provider.accepted"; connectionId: string; acceptanceId: string }
  | {
      type: "provider.rejected";
      connectionId: string;
      acceptanceId: string;
      error: string;
    }
  | { type: "provider.event"; connectionId: string; event: ProviderEvent }
  | { type: "provider.closed"; connectionId: string; error?: string }
  | { type: "notification.send"; requestId: string; input: unknown }
  | { type: "paseo_frame"; data: string | Uint8Array; isBinary: boolean }
  | { type: "paseo_close" };

const hooksSchema = z.array(z.string());
const worktreeManagerCapabilitiesSchema = z
  .object({
    hasRemove: z.boolean(),
    hasRestore: z.boolean(),
  })
  .strict();

const tunnelProviderMetadataSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    docsUrl: z.string().optional(),
  })
  .strict();

const providerMetadataSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    iconPath: z.string().optional(),
    docsUrl: z.string().optional(),
    requiresConfiguration: z.boolean().optional(),
    catalogRefresh: ProviderCatalogRefreshModeSchema.optional(),
    hasCatalogCacheKey: z.boolean().optional(),
    hasStatus: z.boolean().optional(),
    installation: z
      .object({
        installUrl: z.string().optional(),
        updateUrl: z.string().optional(),
        hasInspect: z.boolean(),
        hasCheckForUpdates: z.boolean(),
        hasUpdate: z.boolean().optional(),
      })
      .strict()
      .optional(),
    command: z.tuple([z.string().min(1)], z.string()).optional(),
    launchWrap: z.boolean().optional(),
  })
  .strict();
const usageSourceMetadataSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    provider: z.string().min(1).optional(),
    providers: z.array(z.string().min(1)).optional(),
    icon: z.string().optional(),
    refresh: z.enum(["automatic", "manual"]).optional(),
    cacheTtlMs: z.number().finite().positive().optional(),
  })
  .strict();
const ProviderInstallationLaunchSchema = ProviderLaunchSchema.extend({
  resolved: z.boolean(),
}).strict();

const providerConnectRequestSchema = z
  .object({
    launch: ProviderLaunchSchema.optional(),
    clientInfo: ProviderClientInfoSchema.optional(),
    versions: z.array(z.number().int().positive()),
    capabilities: z.array(z.string()),
  })
  .strict();
const frameFields = {
  data: z.union([z.string(), z.instanceof(Uint8Array)]),
  isBinary: z.boolean(),
};

export const PluginProcessRequestSchema: z.ZodType<PluginProcessRequest> = z.discriminatedUnion(
  "type",
  [
    z
      .object({
        type: z.literal("tool.call"),
        requestId: z.string(),
        agent: z
          .object({
            id: z.string(),
            workspaceId: z.string().nullable(),
            parentAgentId: z.string().nullable(),
            provider: z.string(),
            cwd: z.string(),
            title: z.string().nullable(),
            background: z.boolean(),
            metadata: z.record(z.string(), z.custom<JsonValue>()),
          })
          .strict(),
        name: z.string(),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("tool.cancel"), requestId: z.string() }).strict(),
    z.object({ type: z.literal("tools.detach"), agentId: z.string() }).strict(),
    z
      .object({
        type: z.literal("provider.status"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        request: z.object({ launch: ProviderLaunchSchema.optional() }).strict(),
      })
      .strict(),
    z
      .object({
        type: z.enum(["provider.installation.inspect", "provider.installation.update"]),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        request: z.object({ launch: ProviderInstallationLaunchSchema.optional() }).strict(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.installation.check_updates"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        request: z
          .object({
            launch: ProviderInstallationLaunchSchema.optional(),
            installedVersion: z.string().optional(),
          })
          .strict(),
      })
      .strict(),
    z.object({ type: z.literal("provider.installation.cancel"), requestId: z.string() }).strict(),
    z
      .object({
        type: z.literal("initialize"),
        pluginId: z.string().min(1),
        bundle: z.string(),
        appVersion: z.string(),
        pluginDirectory: z.string(),
        settingsDirectory: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.catalog_key"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        options: z.discriminatedUnion("scope", [
          z
            .object({
              scope: z.literal("global"),
              force: z.boolean().optional(),
              launch: ProviderLaunchSchema.optional(),
            })
            .strict(),
          z
            .object({
              scope: z.literal("workspace"),
              cwd: z.string(),
              force: z.boolean().optional(),
              launch: ProviderLaunchSchema.optional(),
            })
            .strict(),
        ]),
      })
      .strict(),
    z
      .object({
        type: z.literal("hook"),
        requestId: z.string(),
        name: z.string(),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("hook.cancel"), requestId: z.string() }).strict(),
    z
      .object({
        type: z.literal("forge.invoke"),
        requestId: z.string(),
        request: ForgeInvocationSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("vcs.invoke"),
        requestId: z.string(),
        cwd: z.string(),
        request: VcsInvocationSchema,
      })
      .strict(),
    z
      .object({
        type: z.enum(["worktree.create", "worktree.remove", "worktree.restore"]),
        requestId: z.string().min(1),
        request: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("worktree.cancel"), requestId: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("tunnel.status"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
      })
      .strict(),
    z.object({ type: z.literal("tunnel.status.cancel"), requestId: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("tunnel.open"),
        exposureId: z.string().min(1),
        providerId: z.string().min(1),
        target: TunnelTargetSchema,
      })
      .strict(),
    z.object({ type: z.literal("tunnel.close"), exposureId: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("usage.fetch"),
        requestId: z.string(),
        sourceId: z.string(),
        input: z.unknown(),
      })
      .strict(),
    z
      .object({
        type: z.literal("usage.discover"),
        requestId: z.string(),
        sourceId: z.string(),
        scope: UsageScopeSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("invoke"),
        requestId: z.string().min(1),
        method: z.string().min(1),
        input: z.unknown(),
      })
      .strict(),
    z
      .object({
        type: z.literal("subscribe"),
        requestId: z.string().min(1),
        subscriptionId: z.string().min(1),
        method: z.string().min(1),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("unsubscribe"), subscriptionId: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("provider.connect"),
        providerId: z.string().min(1),
        connectionId: z.string().min(1),
        request: providerConnectRequestSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.send"),
        connectionId: z.string().min(1),
        acceptanceId: z.string().min(1),
        input: ProviderInputSchema,
      })
      .strict(),
    z.object({ type: z.literal("provider.close"), connectionId: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("notification.result"),
        requestId: z.string().min(1),
        result: z.discriminatedUnion("status", [
          z
            .object({
              status: z.literal("sent"),
              notificationId: z.string().min(1),
            })
            .strict(),
          z.object({ status: z.literal("suppressed"), reason: z.literal("focused") }).strict(),
          z.object({ status: z.literal("deduplicated") }).strict(),
          z.object({ status: z.literal("rate_limited") }).strict(),
        ]),
      })
      .strict(),
    z
      .object({
        type: z.literal("notification.error"),
        requestId: z.string().min(1),
        error: z.string(),
      })
      .strict(),
    z.object({ type: z.literal("shutdown") }).strict(),
    z.object({ type: z.literal("paseo_frame"), ...frameFields }).strict(),
    z.object({ type: z.literal("paseo_close") }).strict(),
  ],
);

export const PluginProcessMessageSchema: z.ZodType<PluginProcessMessage> = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("settings.changed"), settingsId: z.string() }).strict(),
    z.object({ type: z.literal("hooks.changed"), hooks: hooksSchema }).strict(),
    z.object({ type: z.literal("vcs.changed"), root: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("worktree_manager.changed"),
        worktreeManager: worktreeManagerCapabilitiesSchema.nullable(),
      })
      .strict(),
    z
      .object({
        type: z.literal("tunnel_providers.changed"),
        tunnelProviders: z.array(tunnelProviderMetadataSchema),
      })
      .strict(),
    z
      .object({
        type: z.literal("ready"),
        methods: z.array(z.string()),
        subscriptions: z.array(z.string()).optional(),
        providers: z.array(providerMetadataSchema),
        usageSources: z.array(usageSourceMetadataSchema).optional(),
        forge: ForgeRegistrationSchema.optional(),
        hasVcsProvider: z.boolean().optional(),
        hooks: hooksSchema.optional(),
        worktreeManager: worktreeManagerCapabilitiesSchema.nullable().optional(),
        tunnelProviders: z.array(tunnelProviderMetadataSchema).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("tunnel.event"),
        exposureId: z.string().min(1),
        event: TunnelEventSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("tunnel.closed"),
        exposureId: z.string().min(1),
        error: z.string().optional(),
      })
      .strict(),
    z
      .object({ type: z.literal("result"), requestId: z.string().min(1), output: z.unknown() })
      .strict(),
    z
      .object({ type: z.literal("error"), requestId: z.string().min(1), error: z.string() })
      .strict(),
    z
      .object({
        type: z.literal("provider.installation.report"),
        requestId: z.string().min(1),
        report: ProviderUpdateReportSchema,
      })
      .strict(),
    z.object({ type: z.literal("fatal"), error: z.string() }).strict(),
    z
      .object({
        type: z.literal("subscription.event"),
        subscriptionId: z.string().min(1),
        event: z.unknown(),
      })
      .strict(),
    z
      .object({
        type: z.literal("subscription.closed"),
        subscriptionId: z.string().min(1),
        error: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.connected"),
        connectionId: z.string().min(1),
        version: z.number().int().positive(),
        capabilities: z.array(z.string()),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.connect_failed"),
        connectionId: z.string().min(1),
        error: z.string(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accepted"),
        connectionId: z.string().min(1),
        acceptanceId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.rejected"),
        connectionId: z.string().min(1),
        acceptanceId: z.string().min(1),
        error: z.string(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.event"),
        connectionId: z.string().min(1),
        event: ProviderEventSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.closed"),
        connectionId: z.string().min(1),
        error: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("notification.send"),
        requestId: z.string().min(1),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("paseo_frame"), ...frameFields }).strict(),
    z.object({ type: z.literal("paseo_close") }).strict(),
  ],
);
