import type { CheckoutCommands } from "./checkout/commands.js";
import { areEquivalentPaths, isPathInsideRoot, normalizePathForIdentity } from "../utils/path.js";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { getCheckoutIdentity } from "../utils/checkout-git.js";
import type { ProjectVcsSelection } from "@getpaseo/protocol/messages";
import type {
  PersistedProjectRecord,
  ProjectRegistry,
  WorkspaceRegistry,
} from "./workspace-registry.js";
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
  workingCopyRoot?: string;
  openWorkingCopy?(projectRoot: string): Promise<WorkspaceVcsProvider | null>;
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

type DetectProvider = (
  cwd: string,
  preferredPluginId?: string,
  projectRoot?: string,
) => Promise<WorkspaceVcsProvider | null>;

async function resolveSelected(
  cwd: string,
  selection: ProjectVcsSelection,
  detect: DetectProvider,
) {
  const { providerId, projectRoot } = selection;
  if (providerId === "git") {
    const identity = await getCheckoutIdentity(cwd);
    const root = await getCheckoutIdentity(projectRoot);
    if (!identity.isGit || !root.isGit || !areEquivalentPaths(identity.repoRoot, root.repoRoot)) {
      throw new Error(`Git cannot open ${cwd} under project root ${projectRoot}`);
    }
    return null; // The built-in Git service owns this checkout.
  }
  const provider = await detect(cwd, providerId, projectRoot);
  if (
    !provider ||
    provider.checkout.providerId !== providerId ||
    !areEquivalentPaths(provider.checkout.root, projectRoot)
  ) {
    throw new Error(`VCS provider ${providerId} cannot open project root ${projectRoot}`);
  }
  return provider;
}

export async function validateProjectVcs(
  cwd: string,
  input: ProjectVcsSelection,
  detect: DetectProvider,
  available: string[],
) {
  if (!available.includes(input.providerId))
    throw new Error(`VCS provider is unavailable: ${input.providerId}`);
  if (!isAbsolute(input.projectRoot)) throw new Error("Choose an absolute project root");
  const directory = await realpath(cwd);
  const projectRoot = await realpath(input.projectRoot);
  if (!(await stat(projectRoot)).isDirectory() || !isPathInsideRoot(projectRoot, directory)) {
    throw new Error("The project root must be a directory containing the opened folder");
  }
  const selection = { ...input, projectRoot };
  await resolveSelected(directory, selection, detect);
  return selection;
}

export async function createWorkspaceVcsResolver(
  registry: WorkspaceRegistry,
  detect: DetectProvider,
  projects?: ProjectRegistry,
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
  const selections = new Map<
    string,
    { directory: string; selection: ProjectVcsSelection | null }
  >();
  function track(project: PersistedProjectRecord) {
    selections.delete(project.projectId);
    if (!project.archivedAt && project.vcsSelection !== undefined) {
      selections.set(project.projectId, {
        directory: normalizePathForIdentity(project.rootPath),
        selection: project.vcsSelection,
      });
    }
  }
  for (const project of (await projects?.list()) ?? []) track(project);
  const listeners = new Set<(directory: string) => void>();
  const stop = projects?.subscribeToMutations?.(({ projectId, project }) => {
    const before = selections.get(projectId);
    if (project) track(project);
    else selections.delete(projectId);
    const after = selections.get(projectId);
    if (
      before?.directory === after?.directory &&
      before?.selection?.providerId === after?.selection?.providerId &&
      before?.selection?.projectRoot === after?.selection?.projectRoot
    )
      return;
    const directory = after?.directory ?? before?.directory;
    if (directory) for (const listener of listeners) listener(directory);
  });
  return {
    onSelectionChanged(listener: (directory: string) => void) {
      listeners.add(listener);
    },
    dispose: () => {
      listeners.clear();
      dispose?.();
      stop?.();
    },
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
      if (!owners.size && !selections.size) return detect(cwd);
      const directory = normalizePathForIdentity(cwd);
      const binding =
        [...selections.values()]
          .filter((item) => isPathInsideRoot(item.directory, directory))
          .sort((a, b) => b.directory.length - a.directory.length)[0] ??
        [...selections.values()].find(
          (item) => item.selection && areEquivalentPaths(item.selection.projectRoot, directory),
        );
      if (binding)
        return binding.selection
          ? resolveSelected(directory, binding.selection, detect)
          : detect(directory);
      let owner: Owner | undefined;
      for (const candidate of owners.values()) {
        if (
          isPathInsideRoot(candidate.root, directory) &&
          (!owner || candidate.root.length > owner.root.length)
        )
          owner = candidate;
      }
      const provider = await detect(cwd, owner?.checkout.providerId, owner?.checkout.projectRoot);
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
