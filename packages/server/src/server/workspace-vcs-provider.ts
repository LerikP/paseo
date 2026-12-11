import type { CheckoutCommands } from "./checkout/commands.js";
import { areEquivalentPaths, isPathInsideRoot, normalizePathForIdentity } from "../utils/path.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";
import type {
  VcsBranch,
  VcsBranchQuery,
  VcsComparison,
  VcsHistory,
  VcsWorkingCopyCreateOptions,
  VcsWorkingCopyState,
  VcsWorkingCopyProject,
} from "@getpaseo/plugin/server";
import type {
  ParsedDiffFile,
  WorkspaceVcsCheckout,
  WorkspaceVcsStatus,
} from "@getpaseo/protocol/messages";

/** Operations bound to the checkout and plugin process that claimed it. */
export interface WorkspaceVcsProvider extends CheckoutCommands {
  checkout: WorkspaceVcsCheckout;
  workingCopyState?(path: string): Promise<{ state: VcsWorkingCopyState; projectRoot?: string }>;
  createWorkingCopy?(options: VcsWorkingCopyCreateOptions): Promise<void | VcsWorkingCopyProject>;
  deleteWorkingCopy?(path: string): Promise<void>;
  reconnectWorkingCopy?(path: string): Promise<void>;
  onChange(listener: () => void): () => void;
  status(): Promise<WorkspaceVcsStatus | null>;
  switchBranch(branch: string): Promise<{ source: "local" | "remote" }>;
  renameBranch(branch: string): Promise<{ currentBranch: string }>;
  commitFile(revision: string, path: string): Promise<ParsedDiffFile | null>;
  history(): Promise<VcsHistory>;
  branches(options: VcsBranchQuery): Promise<VcsBranch[]>;
  diff(comparison: VcsComparison): Promise<ParsedDiffFile[]>;
}

export async function createWorkspaceVcsResolver(
  registry: WorkspaceRegistry,
  detect: (cwd: string, preferredPluginId?: string) => Promise<WorkspaceVcsProvider | null>,
) {
  interface Owner {
    checkout: WorkspaceVcsCheckout;
    root: string;
  }
  const owners = new Map<string, Owner>();
  function recordOwner(workspaceId: string, checkout: WorkspaceVcsCheckout) {
    owners.set(workspaceId, { checkout, root: normalizePathForIdentity(checkout.root) });
  }
  for (const workspace of await registry.listActive()) {
    if (workspace.vcs) recordOwner(workspace.workspaceId, workspace.vcs);
  }
  const dispose = registry.subscribeToMutations?.(({ kind, workspaceId, workspace }) => {
    if (kind === "upsert" && workspace?.vcs && !workspace.archivedAt)
      recordOwner(workspaceId, workspace.vcs);
    else owners.delete(workspaceId);
  });
  return {
    dispose,
    async listWorktrees(checkout: WorkspaceVcsCheckout) {
      const records = (await registry.listActive()).filter(
        (workspace) =>
          workspace.vcs?.providerId === checkout.providerId &&
          workspace.vcs &&
          !workspace.archivedAt,
      );
      const source =
        records.find(
          (workspace) =>
            workspace.isPaseoOwnedWorktree &&
            workspace.vcs &&
            areEquivalentPaths(workspace.vcs.root, checkout.root),
        )?.mainRepoRoot ?? checkout.root;
      const paths = new Map<string, { path: string; createdAt: string; branchName?: string }>();
      for (const workspace of records) {
        if (
          workspace.isPaseoOwnedWorktree &&
          workspace.mainRepoRoot &&
          workspace.vcs &&
          areEquivalentPaths(workspace.mainRepoRoot, source)
        )
          paths.set(workspace.vcs.root, {
            path: workspace.vcs.root,
            createdAt: workspace.createdAt,
            branchName: workspace.branch ?? undefined,
          });
      }
      return [...paths.values()];
    },
    async resolve(cwd: string) {
      if (!owners.size) return detect(cwd);
      const directory = normalizePathForIdentity(cwd);
      let owner: Owner | undefined;
      for (const candidate of owners.values()) {
        if (
          isPathInsideRoot(candidate.root, directory) &&
          (!owner || candidate.root.length > owner.root.length)
        )
          owner = candidate;
      }
      const provider = await detect(cwd, owner?.checkout.providerId);
      if (
        owner &&
        (owner.checkout.providerId !== provider?.checkout.providerId ||
          owner.root !== normalizePathForIdentity(provider.checkout.root))
      ) {
        throw new Error(
          `VCS provider ${owner.checkout.providerId} cannot open ${owner.checkout.root}`,
        );
      }
      return provider;
    },
  };
}
