import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ZodError } from "zod";
import { createNameId } from "mnemonic-id";
import type {
  PluginWorktreeCreateRequest,
  VcsWorkingCopyCreateOptions,
  VcsWorkingCopyState,
} from "@getpaseo/plugin/server";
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
  const resolveProvider = deps.workspaceGitService?.resolveVcsProvider?.bind(
    deps.workspaceGitService,
  );
  if (
    !provider.checkout.capabilities?.includes("worktree") ||
    (!provider.createWorkingCopy && !managers) ||
    !resolveProvider
  )
    throw new Error(`VCS provider ${providerId} does not manage isolated workspaces`);
  const request = await prepareCreateRequest(input, deps, provider);
  const directory = request.path;
  const untrustedSource = (await deps.sourceTrust?.(root)) ?? undefined;
  const { createWorkingCopy, workingCopyState } = provider;
  let projectRoot: string | undefined;
  if (createWorkingCopy && workingCopyState) {
    projectRoot = await createProviderWorkingCopy(createWorkingCopy, workingCopyState, {
      path: directory,
      sourceProjectDirectory: resolve(input.cwd),
      branch: request.branch,
      baseRef: request.kind === "branch-off" ? request.baseRef : undefined,
      untrusted: Boolean(untrustedSource),
    });
  } else {
    const managed = await managers?.createWorktree(
      { ...request, untrusted: Boolean(untrustedSource) },
      { preferredPluginId: providerId },
    );
    if (!managed || managed.pluginId !== providerId || !areEquivalentPaths(managed.path, directory))
      throw new Error(
        `VCS provider ${providerId} did not create its assigned worktree: ${directory}`,
      );
  }
  const owner = await verifyCreatedProject(
    providerId,
    directory,
    projectRoot,
    provider.openWorkingCopy ?? resolveProvider,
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
    projectRoot,
    untrustedSource,
    repoRoot: root,
    created: true,
  };
}

async function verifyCreatedProject(
  providerId: string,
  directory: string,
  projectRoot: string | undefined,
  resolveProvider: (cwd: string) => Promise<WorkspaceVcsProvider | null>,
) {
  const root = projectRoot ?? directory;
  if (!isAbsolute(root) || resolve(root) !== root || !isPathInsideRoot(directory, root))
    throw new Error(`Invalid project root for working copy ${directory}: ${root}`);
  return verifyProviderWorktree(providerId, root, resolveProvider);
}

// Otherwise lost-reply recovery can mistake another concurrent create for our own.
const pendingCopies = new Set<string>();

async function createProviderWorkingCopy(
  create: NonNullable<WorkspaceVcsProvider["createWorkingCopy"]>,
  inspect: InspectWorkingCopy,
  options: VcsWorkingCopyCreateOptions,
) {
  const { path } = options;
  if (pendingCopies.has(path)) throw new Error(`Worktree already exists: ${path}`);
  pendingCopies.add(path);
  try {
    if ((await inspect(path)).state !== "missing")
      throw new Error(`The provider already has a working copy at ${path}`);
    const { reply, inspection } = await verifyWorkingCopyMutation(inspect, path, "connected", () =>
      create(options),
    );
    if (
      reply &&
      inspection.projectRoot &&
      !areEquivalentPaths(reply.projectRoot, inspection.projectRoot)
    )
      throw new Error(`The provider reported conflicting project roots for ${path}`);
    return reply?.projectRoot ?? inspection.projectRoot;
  } finally {
    pendingCopies.delete(path);
  }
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
  const { workingCopyRoot } = provider;
  if (workingCopyRoot && !slug) throw new Error("Choose a non-empty worktree slug");
  const baseDir = workingCopyRoot ?? resolvePaseoWorktreesBaseRoot(input);
  await mkdir(baseDir, { recursive: true });
  const directory = join(
    await realpath(baseDir),
    workingCopyRoot ? slug : `${slug}-${randomUUID()}`,
  );
  const placement = {
    repoRoot: root,
    sourceCheckout: root,
    path: directory,
    branch,
    slug,
  };
  const initial: PluginWorktreeCreateRequest =
    baseRef === undefined
      ? { ...placement, kind: "checkout-branch" }
      : { ...placement, kind: "branch-off", baseRef };
  return initial;
}

export async function verifyProviderWorktree(
  providerId: string,
  root: string,
  resolveProvider: (cwd: string) => Promise<WorkspaceVcsProvider | null | undefined>,
) {
  if (
    !(await lstat(root)).isDirectory() ||
    !areEquivalentPaths(await realpath(root), resolve(root))
  )
    throw new Error(`Isolated workspace path has changed: ${root}`);
  const provider = await resolveProvider(root);
  if (
    !provider ||
    provider.checkout.providerId !== providerId ||
    !areEquivalentPaths(provider.checkout.root, root)
  )
    throw new Error(`VCS provider ${providerId} cannot open ${root}`);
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

type InspectWorkingCopy = NonNullable<WorkspaceVcsProvider["workingCopyState"]>;

export async function inspectRecordedWorkingCopy(
  inspect: InspectWorkingCopy,
  path: string,
  projectRoot: string,
) {
  const snapshot = await inspect(path);
  if (snapshot.projectRoot && !areEquivalentPaths(snapshot.projectRoot, projectRoot))
    throw new Error(`The provider reported a different project root for ${path}`);
  return snapshot;
}

/** Inspect after a lost IPC reply without running the mutation again. */
export async function verifyWorkingCopyMutation<T>(
  inspect: InspectWorkingCopy,
  path: string,
  expected: VcsWorkingCopyState,
  mutate: () => Promise<T>,
) {
  let reply: T | undefined;
  try {
    reply = await mutate();
  } catch (error) {
    // A malformed success reply is a contract error, even if inspection reports success.
    if (error instanceof ZodError) throw error;
    const inspection = await inspect(path).catch(() => null);
    if (inspection?.state !== expected) throw error;
    return { inspection, reply };
  }
  const inspection = await inspect(path);
  if (inspection.state !== expected)
    throw new Error(
      `The provider did not report the expected working copy state (${expected}) at ${path}`,
    );
  return { inspection, reply };
}

export async function resolveWorkingCopySource(
  vcs: WorkspaceVcsCheckout,
  path: string,
  source: string | null,
  resolveProvider: (cwd: string) => Promise<WorkspaceVcsProvider | null>,
) {
  if (!source || !isPathInsideRoot(path, vcs.root) || isPathInsideRoot(path, source))
    throw new Error("Missing isolated workspace ownership");
  if (
    !areEquivalentPaths(await realpath(dirname(path)), dirname(path)) ||
    ((await worktreePathExists(path)) && (await lstat(path)).isSymbolicLink())
  )
    throw new Error(`The recorded working copy path has changed: ${path}`);
  const owner = await resolveProvider(source);
  if (
    !owner ||
    owner.checkout.providerId !== vcs.providerId ||
    !areEquivalentPaths(owner.checkout.root, source)
  )
    throw new Error("The source checkout is unavailable from its VCS provider");
  return owner;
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
  if (!source || isPathInsideRoot(path, source))
    throw new Error("Missing isolated workspace ownership");
  if (vcs.capabilities?.includes("workingCopyState")) {
    await deleteProviderCopy(vcs, path, source, input.resolveProvider);
    return;
  }
  if (!areEquivalentPaths(path, vcs.root)) throw new Error("Missing isolated workspace ownership");
  const owner = await verifyProviderWorktree(vcs.providerId, path, input.resolveProvider);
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

async function deleteProviderCopy(
  vcs: WorkspaceVcsCheckout,
  path: string,
  source: string,
  resolveProvider: (cwd: string) => Promise<WorkspaceVcsProvider | null>,
) {
  const owner = await resolveWorkingCopySource(vcs, path, source, resolveProvider);
  const { workingCopyState, deleteWorkingCopy } = owner;
  if (!workingCopyState || !deleteWorkingCopy)
    throw new Error(`VCS provider ${vcs.providerId} does not support working copy deletion`);
  const { state } = await inspectRecordedWorkingCopy(workingCopyState, path, vcs.root);
  if (state === "connected")
    await verifyProviderWorktree(
      vcs.providerId,
      vcs.root,
      owner.openWorkingCopy ?? resolveProvider,
    );
  if (state !== "missing") {
    await verifyWorkingCopyMutation(workingCopyState, path, "missing", () =>
      deleteWorkingCopy(path),
    );
  }
}
