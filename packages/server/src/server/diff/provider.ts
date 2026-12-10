import {
  TOTAL_DIFF_MAX_BYTES,
  type CheckoutDiffCompare,
  type CheckoutDiffResult,
} from "../../utils/checkout-git.js";
import { toDiffBody } from "./body.js";
import { createHash } from "node:crypto";
import type { VcsComparison } from "@getpaseo/plugin/server";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import type { DiffEntry } from "@getpaseo/protocol/binary-frames/index";
import type { WorkspaceVcsProvider } from "../workspace-vcs-provider.js";
import type { Comparison, ListedFile } from "./git.js";

export type WorkspaceComparison = Comparison<Pick<ListedFile, "entry" | "identity">>;

export async function providerComparisonBase(
  provider: WorkspaceVcsProvider,
  compare: CheckoutDiffCompare,
) {
  if (compare.mode === "uncommitted") return "HEAD";
  return compare.baseRef ?? (await provider.status())?.baseRef ?? null;
}

export async function readProviderCheckoutDiff(
  provider: WorkspaceVcsProvider,
  compare: CheckoutDiffCompare,
): Promise<CheckoutDiffResult> {
  const baseRef = await providerComparisonBase(provider, compare);
  const files = baseRef
    ? await provider.diff({
        base: { kind: "rev", rev: baseRef },
        head:
          compare.mode === "base"
            ? { kind: "rev", rev: "HEAD" }
            : { kind: compare.stagedOnly ? "index" : "worktree" },
        mergeBase: compare.mode !== "uncommitted",
        ignoreWhitespace: compare.ignoreWhitespace,
        highlight: false,
      })
    : [];
  const prefix = { add: "+", remove: "-", context: " ", header: "" };
  const patch: string[] = [];
  let bytes = 0;
  for (const file of files) {
    const lines = [
      `--- ${file.isNew ? "/dev/null" : "a/" + (file.oldPath ?? file.path)}`,
      `+++ ${file.isDeleted ? "/dev/null" : "b/" + file.path}`,
    ];
    for (const hunk of file.hunks) {
      lines.push(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`);
      for (const line of hunk.lines) {
        if (line.type !== "header" || !line.content.startsWith("@@"))
          lines.push(prefix[line.type] + line.content);
      }
    }
    const text = lines.join("\n") + "\n";
    bytes += Buffer.byteLength(text);
    if (bytes > TOTAL_DIFF_MAX_BYTES) return { diff: "", structured: [], diffTooLarge: true };
    patch.push(text);
  }
  return { diff: patch.join(""), structured: compare.includeStructured ? files : undefined };
}

export async function readProviderComparison(
  provider: WorkspaceVcsProvider,
  { base, head, mergeBase, ignoreWhitespace, highlight }: VcsComparison,
): Promise<WorkspaceComparison> {
  const parsed = await provider.diff({ base, head, mergeBase, ignoreWhitespace, highlight });
  const byPath = new Map(parsed.map((file) => [file.path, file]));
  const files = parsed.map((file) => {
    const entry: DiffEntry = {
      path: file.path,
      oldPath: file.oldPath ?? null,
      change: changeKind(file),
      content: file.status === "binary" ? "binary" : "text",
      additions: file.additions,
      deletions: file.deletions,
      body: file.status !== "binary",
    };
    const identity = createHash("sha256").update(JSON.stringify(file)).digest("hex");
    return { entry, identity };
  });
  return {
    files,
    baseSha: "",
    headSha: "",
    mergeBaseSha: "",
    metrics: { highlightCalls: 0 },
    close: async () => {},
    selectBodies() {},
    hasInterpretationChanged: async () => false,
    async read({ entry }, budget) {
      const file = byPath.get(entry.path)!;
      if (file.status === "too_large") return { kind: "too_large" };
      const body = toDiffBody(file);
      const bytes = Buffer.byteLength(JSON.stringify(body));
      if (bytes > Math.min(budget?.remainingBytes ?? Infinity, budget?.maxPatchBytes ?? Infinity))
        return { kind: "too_large" };
      return { kind: "ready", body, bytes };
    },
  };
}

function changeKind(file: ParsedDiffFile): DiffEntry["change"] {
  if (file.oldPath) return "renamed";
  if (file.isNew) return "added";
  if (file.isDeleted) return "deleted";
  return "modified";
}
