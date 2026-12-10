import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createNameId } from "mnemonic-id";
import type { PluginWorktreeCreateRequest } from "@getpaseo/plugin/server";
import type { WorkspaceVcsCheckout } from "@getpaseo/protocol/messages";
import { resolvePaseoWorktreesBaseRoot, slugify } from "../../utils/worktree.js";
import { areEquivalentPaths, isPathInsideRoot } from "../../utils/path.js";
import type { PluginWorktreeManagerRuntime } from "../plugins/runtime.js";
import type { WorkspaceVcsProvider } from "../workspace-vcs-provider.js";
import type {
  CreateWorktreeCoreDeps,
  CreateWorktreeCoreInput,
  CreateWorktreeCoreResult,
} from "../worktree-core.js";

export async function createProviderWorktree(
  input: CreateWorktreeCoreInput,
  deps: CreateWorktreeCoreDeps,
  provider: WorkspaceVcsProvider,
): Promise<CreateWorktreeCoreResult> {
  const { root, providerId } = provider.checkout;
  const managers = deps.worktreeManagers;
  const service = deps.workspaceGitService;
  if (
    !provider.checkout.capabilities?.includes("worktree") ||
    !managers ||
    !service?.resolveVcsProvider
  )
    throw new Error(`VCS provider ${providerId} does not manage isolated workspaces`);
  const request = await prepareCreateRequest(input, deps, provider);
  const directory = request.path;
  const untrustedSource = (await deps.sourceTrust?.(root)) ?? undefined;
  const managed = await managers.createWorktree(
    { ...request, untrusted: Boolean(untrustedSource) },
    { preferredPluginId: providerId },
  );
  if (!managed || managed.pluginId !== providerId || !areEquivalentPaths(managed.path, directory))
    throw new Error(
      `VCS provider ${providerId} did not create its assigned worktree: ${directory}`,
    );
  const owner = await verifyProviderWorktree(
    providerId,
    directory,
    await service.resolveVcsProvider(directory),
  );
  return {
    worktree: {
      worktreePath: directory,
      branchName: request.branch,
      comparisonBaseRef: request.kind === "branch-off" ? request.baseRef : null,
      worktreeManagerPluginId: providerId,
    },
    intent:
      request.kind === "branch-off"
        ? { kind: "branch-off", branchName: request.branch, baseBranch: request.baseRef }
        : { kind: "checkout-branch", branchName: request.branch },
    vcs: owner.checkout,
    untrustedSource,
    repoRoot: root,
    created: true,
  };
}

async function prepareCreateRequest(
  input: CreateWorktreeCoreInput,
  deps: CreateWorktreeCoreDeps,
  provider: WorkspaceVcsProvider,
) {
  const { root, providerId } = provider.checkout;
  if (input.checkoutSource || input.githubPrNumber !== undefined)
    throw new Error(`VCS provider ${providerId} does not support change request checkouts`);
  const initial = await initialCreateRequest(input, provider);
  const directory = initial.path;
  const request = (await deps.lifecycle?.before("worktree.create.before", initial)) ?? initial;
  if (
    request.path !== directory ||
    request.kind !== initial.kind ||
    request.repoRoot !== root ||
    request.sourceCheckout !== root
  )
    throw new Error("A provider worktree must use its assigned checkout path and source");
  if (await worktreePathExists(directory)) throw new Error(`Worktree already exists: ${directory}`);
  return request;
}

async function initialCreateRequest(
  input: CreateWorktreeCoreInput,
  provider: WorkspaceVcsProvider,
) {
  const { root } = provider.checkout;
  const switching = input.action === "checkout";
  const branch = switching
    ? input.refName
    : (input.branchName ?? input.worktreeSlug ?? createNameId());
  if (!branch?.trim()) throw new Error("A branch name is required");
  const slug = slugify(input.worktreeSlug ?? branch);
  const baseRef = switching
    ? undefined
    : (input.refName ?? input.baseBranch ?? (await provider.status())?.baseRef);
  if (!switching && !baseRef) throw new Error("Select a base for the isolated workspace");
  const baseDir = resolvePaseoWorktreesBaseRoot(input);
  await mkdir(baseDir, { recursive: true });
  const directory = join(await realpath(baseDir), `${slug}-${randomUUID()}`);
  const placement = { repoRoot: root, sourceCheckout: root, path: directory, branch, slug };
  const initial: PluginWorktreeCreateRequest =
    baseRef === undefined
      ? { ...placement, kind: "checkout-branch" }
      : { ...placement, kind: "branch-off", baseRef };
  return initial;
}

export async function verifyProviderWorktree(
  providerId: string,
  root: string,
  provider: WorkspaceVcsProvider | null | undefined,
) {
  if (
    !provider ||
    provider.checkout.providerId !== providerId ||
    !areEquivalentPaths(provider.checkout.root, root)
  )
    throw new Error(`VCS provider ${providerId} cannot open ${root}`);
  if (
    !(await lstat(root)).isDirectory() ||
    !areEquivalentPaths(await realpath(root), resolve(root))
  )
    throw new Error(`Isolated workspace path has changed: ${root}`);
  return provider;
}

export async function worktreePathExists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function removeProviderWorktree(input: {
  vcs: WorkspaceVcsCheckout;
  path: string;
  source: string | null;
  reason: "archive" | "rollback";
  force: boolean;
  untrusted?: boolean;
  managers?: Pick<PluginWorktreeManagerRuntime, "removeWorktree">;
  resolveProvider: (cwd: string) => Promise<WorkspaceVcsProvider | null>;
}) {
  const { vcs, path, source, managers } = input;
  if (!source || !areEquivalentPaths(path, vcs.root) || isPathInsideRoot(path, source))
    throw new Error("Missing isolated workspace ownership");
  const owner = await verifyProviderWorktree(
    vcs.providerId,
    path,
    await input.resolveProvider(path),
  );
  const status = await owner.status();
  if (!input.force && (!status?.aheadBehind || status.dirty || status.aheadBehind.ahead > 0))
    throw new Error(
      "Cannot safely remove this workspace: local changes or unpublished commits may be lost",
    );
  const removed = await managers?.removeWorktree(
    {
      repoRoot: source,
      path,
      branch: status?.branch ?? null,
      reason: input.reason,
      force: input.force,
      untrusted: input.untrusted ?? false,
    },
    { preferredPluginId: vcs.providerId },
  );
  if (removed?.pluginId !== vcs.providerId || (await worktreePathExists(path)))
    throw new Error(`VCS provider ${vcs.providerId} did not remove ${path}`);
}
