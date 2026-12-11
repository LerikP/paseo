import { z } from "zod";
import type { ForgeService } from "../../services/forge-service.js";
import type { ForgeInvocation } from "./plugin-process-protocol.js";

const createdPr = z.object({
  number: z.number().int().positive(),
  url: z.url({ protocol: /^https?$/ }),
});
const currentPr = createdPr.extend({
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  isDraft: z.boolean().optional(),
  baseRefName: z.string(),
  headRefName: z.string(),
});

export function createPluginForgeService(
  id: string,
  canCreate: boolean,
  invoke: (request: ForgeInvocation) => Promise<unknown>,
): ForgeService {
  async function unsupported(): Promise<never> {
    throw new Error(`Forge ${id} does not support this operation`);
  }
  return {
    actions: canCreate ? ["create"] : [],
    async getCurrentPullRequestStatus({ cwd, headRef }) {
      const pr = currentPr
        .nullable()
        .parse(await invoke({ operation: "status", cwd, head: headRef }));
      if (!pr) return null;
      return {
        ...pr,
        isMerged: pr.state === "merged",
        mergeable: "UNKNOWN",
        checks: [],
        checksStatus: "none",
        reviewDecision: null,
      };
    },
    async createPullRequest(input) {
      if (!canCreate) return unsupported();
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
    getCheckDetails: unsupported,
    searchIssuesAndPrs: unsupported,
    mergePullRequest: unsupported,
    enablePullRequestAutoMerge: unsupported,
    disablePullRequestAutoMerge: unsupported,
  };
}
