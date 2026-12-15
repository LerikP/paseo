import { isDeepStrictEqual } from "node:util";
import { randomBytes } from "node:crypto";
import { isRealpathInsideRoot } from "../utils/path.js";

import type {
  ProjectCheckoutLitePayload,
  ProjectPlacementPayload,
} from "@getpaseo/protocol/messages";
import type { PersistedWorkspaceRecord } from "./workspace-registry.js";

export type PersistedProjectKind = "git" | "non_git";
export type PersistedWorkspaceKind = "local_checkout" | "worktree" | "directory";

export function generateWorkspaceId(): string {
  return `wks_${randomBytes(8).toString("hex")}`;
}

export function generateProjectId(): string {
  return `prj_${randomBytes(8).toString("hex")}`;
}

export function deriveProjectKind(checkout: ProjectCheckoutLitePayload): PersistedProjectKind {
  return checkout.isGit ? "git" : "non_git";
}

export function deriveWorkspaceKind(checkout: ProjectCheckoutLitePayload): PersistedWorkspaceKind {
  if (!checkout.isGit) {
    return checkout.vcs ? "local_checkout" : "directory";
  }
  return checkout.mainRepoRoot ? "worktree" : "local_checkout";
}

export function deriveWorkspaceDisplayName(input: {
  cwd: string;
  checkout: ProjectCheckoutLitePayload;
}): string {
  const branch = input.checkout.currentBranch?.trim() ?? null;
  if (branch && branch.toUpperCase() !== "HEAD") return branch;

  const segments = input.cwd.replace(/\\/g, "/").split("/").filter(Boolean);
  return segments[segments.length - 1] ?? input.cwd;
}

export type PersistedWorkspacePlacement = Pick<
  PersistedWorkspaceRecord,
  | "cwd"
  | "vcs"
  | "kind"
  | "displayName"
  | "branch"
  | "worktreeRoot"
  | "baseBranch"
  | "isPaseoOwnedWorktree"
  | "mainRepoRoot"
>;

export type MutableWorkspacePlacement = Pick<
  PersistedWorkspaceRecord,
  "kind" | "branch" | "worktreeRoot" | "isPaseoOwnedWorktree" | "mainRepoRoot" | "vcs"
>;

export type InitialWorkspacePlacementInput =
  | {
      source: "checkout";
      cwd: string;
      checkout: ProjectCheckoutLitePayload;
    }
  | {
      source: "created_worktree";
      cwd: string;
      worktreeRoot: string;
      branch: string | null;
      baseBranch: string | null;
      mainRepoRoot: string;
    };

export interface WorkspacePlacementUpdate {
  workspace: PersistedWorkspaceRecord;
  fields: Partial<MutableWorkspacePlacement>;
}

/** Defines the complete persisted placement for every new workspace. */
export function initialWorkspacePlacement(
  input: InitialWorkspacePlacementInput,
): PersistedWorkspacePlacement {
  if (input.source === "created_worktree") {
    return {
      cwd: input.cwd,
      kind: "worktree",
      displayName: input.branch || input.cwd,
      branch: input.branch,
      worktreeRoot: input.worktreeRoot,
      baseBranch: input.baseBranch,
      isPaseoOwnedWorktree: true,
      mainRepoRoot: input.mainRepoRoot,
    };
  }

  const branch = normalizeBranch(input.checkout.currentBranch);
  const vcs = input.checkout.isGit ? undefined : input.checkout.vcs;
  return {
    ...(vcs && { vcs }),
    cwd: input.cwd,
    kind: deriveWorkspaceKind(input.checkout),
    displayName: deriveWorkspaceDisplayName(input),
    branch,
    worktreeRoot: input.checkout.isGit
      ? (input.checkout.worktreeRoot ?? input.cwd)
      : (vcs?.root ?? null),
    baseBranch: null,
    isPaseoOwnedWorktree: input.checkout.isGit && input.checkout.isPaseoOwnedWorktree,
    mainRepoRoot: input.checkout.isGit ? input.checkout.mainRepoRoot : null,
  };
}

/**
 * Applies live placement facts without rewriting the workspace's durable name
 * or its selected base branch.
 *
 * A null checkout is an absence, not an observation: nothing was read at the
 * workspace directory, so the recorded placement stands. Only a directory that
 * is there can show that a worktree stopped being one.
 */
function normalizeCheckoutForWorkspace(
  workspace: PersistedWorkspaceRecord,
  checkout: ProjectCheckoutLitePayload,
): ProjectCheckoutLitePayload {
  if (!workspace.isPaseoOwnedDirectory || !checkout.isGit) return checkout;
  if (!checkout.worktreeRoot || !isRealpathInsideRoot(workspace.cwd, checkout.worktreeRoot)) {
    return {
      cwd: workspace.cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    };
  }
  return {
    ...checkout,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
  };
}

export function reconcileWorkspacePlacement(input: {
  workspace: PersistedWorkspaceRecord;
  checkout: ProjectCheckoutLitePayload | null;
  updatedAt: string;
}): WorkspacePlacementUpdate | null {
  if (!input.checkout) return null;
  // The provider may start after reconciliation, or its mount can be temporarily empty.
  if (input.workspace.vcs && !input.checkout.isGit && !input.checkout.vcs) return null;
  const observed = initialWorkspacePlacement({
    source: "checkout",
    cwd: input.workspace.cwd,
    checkout: normalizeCheckoutForWorkspace(input.workspace, input.checkout),
  });
  if (
    input.workspace.vcs &&
    input.workspace.kind === "worktree" &&
    input.workspace.isPaseoOwnedWorktree
  ) {
    if (
      observed.vcs?.providerId !== input.workspace.vcs.providerId ||
      observed.vcs.root !== input.workspace.vcs.root
    )
      return null;
    if (isDeepStrictEqual(observed.vcs, input.workspace.vcs)) return null;
    return {
      workspace: { ...input.workspace, vcs: observed.vcs, updatedAt: input.updatedAt },
      fields: { vcs: observed.vcs },
    };
  }
  const fields: Partial<MutableWorkspacePlacement> = {};
  if (!isDeepStrictEqual(input.workspace.vcs, observed.vcs)) fields.vcs = observed.vcs;
  if (input.workspace.kind !== observed.kind) fields.kind = observed.kind;
  if (input.workspace.branch !== observed.branch) fields.branch = observed.branch;
  if (input.workspace.worktreeRoot !== observed.worktreeRoot)
    fields.worktreeRoot = observed.worktreeRoot;
  if (input.workspace.isPaseoOwnedWorktree !== observed.isPaseoOwnedWorktree)
    fields.isPaseoOwnedWorktree = observed.isPaseoOwnedWorktree;
  if (input.workspace.mainRepoRoot !== observed.mainRepoRoot)
    fields.mainRepoRoot = observed.mainRepoRoot;

  if (Object.keys(fields).length === 0) return null;
  return {
    workspace: { ...input.workspace, ...fields, updatedAt: input.updatedAt },
    fields,
  };
}

/** Projects persisted placement onto the checkout shape sent over the wire. */
export function checkoutFromPersistedWorkspacePlacement(input: {
  workspace: PersistedWorkspaceRecord;
  fallbackBranch?: string | null;
  fallbackWorktreeRoot?: string | null;
}): ProjectPlacementPayload["checkout"] {
  const { workspace } = input;
  if (workspace.vcs || workspace.kind === "directory") {
    return {
      ...(workspace.vcs && { vcs: workspace.vcs }),
      cwd: workspace.cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    };
  }

  const checkout = {
    cwd: workspace.cwd,
    currentBranch: workspace.branch ?? input.fallbackBranch ?? null,
    remoteUrl: null,
    worktreeRoot: workspace.worktreeRoot ?? input.fallbackWorktreeRoot ?? workspace.cwd,
  };
  if (workspace.isPaseoOwnedWorktree && workspace.mainRepoRoot) {
    return {
      ...checkout,
      isGit: true,
      isPaseoOwnedWorktree: true,
      mainRepoRoot: workspace.mainRepoRoot,
    };
  }
  return {
    ...checkout,
    isGit: true,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: workspace.mainRepoRoot ?? null,
  };
}

function normalizeBranch(branch: string | null | undefined): string | null {
  const normalized = branch?.trim() ?? null;
  return normalized && normalized.toUpperCase() !== "HEAD" ? normalized : null;
}

export function checkoutLiteFromGitSnapshot(
  cwd: string,
  git: {
    isGit: boolean;
    currentBranch: string | null;
    remoteUrl: string | null;
    repoRoot: string | null;
    isPaseoOwnedWorktree: boolean;
    mainRepoRoot: string | null;
  },
): ProjectCheckoutLitePayload {
  if (!git.isGit) {
    return {
      cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    };
  }
  if (git.isPaseoOwnedWorktree && git.mainRepoRoot) {
    return {
      cwd,
      isGit: true,
      currentBranch: git.currentBranch,
      remoteUrl: git.remoteUrl,
      worktreeRoot: git.repoRoot ?? cwd,
      isPaseoOwnedWorktree: true,
      mainRepoRoot: git.mainRepoRoot,
    };
  }
  return {
    cwd,
    isGit: true,
    currentBranch: git.currentBranch,
    remoteUrl: git.remoteUrl,
    worktreeRoot: git.repoRoot ?? cwd,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: git.mainRepoRoot,
  };
}
