import type { VcsComparison, VcsProviderRegistration } from "@getpaseo/plugin/server";
import { materializeDiffFile } from "@getpaseo/protocol/binary-frames/index";
import {
  checkoutResolvedBranch,
  resolveBranchCheckout,
  renameCurrentBranch,
  commitChanges,
  discardChanges,
  getCheckoutIdentity,
  getCheckoutStatus,
  listBranchSuggestions,
  listCheckoutCommits,
  pullCurrentBranch,
  pushCurrentBranch,
  setCheckoutPathsStaged,
  TOTAL_DIFF_MAX_BYTES,
  type CheckoutContext,
} from "../../utils/checkout-git.js";
import { listComparison, readGitCommitFile } from "../diff/git.js";

export function createGitVcsProvider(
  context: CheckoutContext,
  reads = { getCheckoutIdentity, getCheckoutStatus, listBranchSuggestions },
) {
  const registration = {
    async detect(cwd: string, readContext = context) {
      const identity = await reads.getCheckoutIdentity(cwd, readContext);
      return identity.isGit ? { root: identity.repoRoot, identity } : null;
    },
    async status(cwd: string, readContext = context) {
      const git = await reads.getCheckoutStatus(cwd, readContext);
      return {
        git,
        branch: git.isGit ? git.currentBranch : null,
        dirty: git.isGit && git.isDirty,
        ...(git.isGit && git.baseRef && { baseRef: git.baseRef }),
        ...(git.isGit && git.aheadBehind && { aheadBehind: git.aheadBehind }),
      };
    },
    history: (cwd) => listCheckoutCommits({ cwd, context }),
    branches: (cwd, query) => reads.listBranchSuggestions(cwd, query),
    diff: readGitDiff,
    switchBranch: (cwd, branch) => switchGitBranch(cwd, branch),
    renameBranch: renameGitBranch,
    commitFile: (cwd, sha, path, signal?: AbortSignal) =>
      readGitCommitFile({ cwd, sha, path, signal }),
    discard: (cwd, paths) => discardChanges(cwd, paths, context),
    setStaged: (cwd, paths, staged) => setCheckoutPathsStaged(cwd, paths, staged, context),
  } satisfies Omit<VcsProviderRegistration, "commit" | "push" | "pull">;
  return {
    ...registration,
    commit: (cwd: string, options: { message: string; addAll: boolean }) =>
      commitChanges(cwd, options, context),
    push: (cwd: string, options?: { forceWithLease?: boolean }) =>
      pushCurrentBranch(cwd, options, context),
    pull: (cwd: string, options?: { rebase?: boolean }) => pullCurrentBranch(cwd, options, context),
    openComparison: listComparison,
  };
}

async function readGitDiff(cwd: string, comparison: VcsComparison) {
  const snapshot = await listComparison({ ...comparison, cwd });
  try {
    snapshot.selectBodies(new Set(snapshot.files.map((file) => file.entry.path)));
    const files = [];
    let remainingBytes = TOTAL_DIFF_MAX_BYTES;
    for (const file of snapshot.files) {
      if (file.entry.content !== "text") {
        files.push(materializeDiffFile(file.entry, null, false));
        continue;
      }
      const result = await snapshot.read(file, { remainingBytes });
      if (result.kind === "ready") remainingBytes -= result.bytes;
      files.push(
        materializeDiffFile(
          file.entry,
          result.kind === "ready" ? result.body : null,
          result.kind === "too_large",
        ),
      );
    }
    return files;
  } finally {
    await snapshot.close();
  }
}

export async function renameGitBranch(cwd: string, branch: string) {
  const result = await renameCurrentBranch(cwd, branch);
  if (!result.currentBranch) throw new Error("Cannot determine the renamed branch");
  return { ...result, currentBranch: result.currentBranch };
}

export async function switchGitBranch(
  cwd: string,
  branch: string,
  resolveRef = resolveBranchCheckout,
  ensureClean = async (directory: string) => {
    const status = await getCheckoutStatus(directory);
    if (status.isGit && status.isDirty)
      throw new Error(
        "Working directory has uncommitted changes. Commit or stash before switching branches.",
      );
  },
) {
  if (
    !/^[A-Za-z0-9._/-]+$/.test(branch) ||
    branch.includes("..") ||
    branch.startsWith("-") ||
    branch.includes("@{")
  )
    throw new Error(`Invalid branch: ${branch}`);
  const resolution = await resolveRef(cwd, branch);
  if (resolution.kind === "not-found") throw new Error(`Branch not found: ${branch}`);
  await ensureClean(cwd);
  return checkoutResolvedBranch({ cwd, resolution });
}
