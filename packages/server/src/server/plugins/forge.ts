import { z } from "zod";
import { ForgeDiscussionPageSchema } from "@getpaseo/protocol/messages";
import { computeChecksStatus, type ForgeService } from "../../services/forge-service.js";
import type { ForgeInvocation, ForgeRegistration } from "./plugin-process-protocol.js";

const createdPr = z.object({
  number: z.number().int().positive(),
  url: z.url({ protocol: /^https?$/ }),
});
const check = z.object({
  name: z.string(),
  status: z.enum(["pending", "success", "failure", "cancelled", "skipped"]),
  url: createdPr.shape.url.nullable(),
  checkRunId: z.number().int().positive().optional(),
  workflow: z.string().optional(),
  duration: z.string().optional(),
});
const details = z.object({
  checkRunId: z.number().int().positive(),
  name: z.string(),
  url: createdPr.shape.url.nullable().optional(),
  output: z
    .object({
      title: z.string().optional(),
      summary: z.string().optional(),
      text: z.string().optional(),
    })
    .optional(),
});
const currentPr = createdPr.extend({
  checks: z.array(check).nullish(),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]).optional(),
  reviewDecision: z.enum(["approved", "pending", "changes_requested"]).nullish(),
  iterationId: z.string().optional(),
  autoMergeEnabled: z.boolean().optional(),
  hasUnpublishedChanges: z.boolean().optional(),
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  isDraft: z.boolean().optional(),
  baseRefName: z.string(),
  headRefName: z.string(),
});

export function createPluginForgeService(
  id: string,
  registration: ForgeRegistration,
  invoke: (request: ForgeInvocation) => Promise<unknown>,
): ForgeService {
  async function unsupported(): Promise<never> {
    throw new Error(`Forge ${id} does not support this operation`);
  }
  return {
    actions: registration.actions,
    async getCurrentPullRequestStatus({ cwd, headRef }) {
      const pr = currentPr
        .nullable()
        .parse(await invoke({ operation: "status", cwd, head: headRef }));
      if (!pr) return null;
      const { iterationId, autoMergeEnabled, hasUnpublishedChanges, ...status } = pr;
      return {
        ...status,
        pluginReview: {
          checksAvailable: pr.checks != null,
          iterationId,
          autoMergeEnabled,
          hasUnpublishedChanges,
          mergeMethods: registration.mergeMethods,
          autoMergeMethods: registration.autoMergeMethods,
        },
        isMerged: pr.state === "merged",
        mergeable: pr.mergeable ?? "UNKNOWN",
        checks: pr.checks ?? [],
        checksStatus: computeChecksStatus(pr.checks ?? []),
        reviewDecision: pr.reviewDecision ?? null,
      };
    },
    async createPullRequest(input) {
      if (!registration.actions.includes(input.draft ? "createDraft" : "create"))
        return unsupported();
      return createdPr.parse(await invoke({ operation: "create", ...input }));
    },
    invalidate() {},
    isAuthenticated: async () => true,
    listPullRequests: unsupported,
    listIssues: unsupported,
    getPullRequest: unsupported,
    getPullRequestHeadRef: unsupported,
    getPullRequestCheckoutTarget: unsupported,
    getPullRequestTimeline: unsupported,
    async getCheckDetails({ cwd, changeRequestNumber, checkRunId }) {
      if (!registration.actions.includes("getCheckDetails") || !changeRequestNumber || !checkRunId)
        return unsupported();
      const result = details.parse(
        await invoke({ operation: "details", cwd, prNumber: changeRequestNumber, checkRunId }),
      );
      if (result.checkRunId !== checkRunId)
        throw new Error("Forge returned details for another check");
      return { ...result, annotations: [], failedJobs: [], truncated: false };
    },
    async listDiscussionThreads(input) {
      if (!registration.actions.includes("listThreads")) return unsupported();
      const page = ForgeDiscussionPageSchema.parse(
        await invoke({ operation: "threads", ...input }),
      );
      for (const thread of page.threads) {
        if (
          thread.anchor &&
          (!thread.iterationId || thread.anchor.endLine < thread.anchor.startLine)
        )
          throw new Error("Inline discussion requires an iteration ID and an ordered line range");
      }
      return page;
    },
    async applyReviewAction({ cwd, prNumber, action }) {
      if (!registration.actions.includes(action.kind)) return unsupported();
      if (action.kind === "merge" || action.kind === "enableAutoMerge") {
        const methods =
          action.kind === "merge" ? registration.mergeMethods : registration.autoMergeMethods;
        if (
          methods ? !action.method || !methods.includes(action.method) : action.method !== undefined
        )
          throw new Error("Unsupported merge method");
      }
      await invoke({ operation: "apply", cwd, prNumber, action });
    },
    searchIssuesAndPrs: unsupported,
    mergePullRequest: unsupported,
    enablePullRequestAutoMerge: unsupported,
    disablePullRequestAutoMerge: unsupported,
  };
}
