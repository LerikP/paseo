import type {
  BranchSuggestionsRequest,
  CheckoutCommit,
  DiffSubscribeRequest,
  ParsedDiffFile,
  WorkspaceVcsStatus,
} from "@getpaseo/protocol/messages";

export type VcsComparison = Omit<DiffSubscribeRequest, "type" | "requestId" | "cwd">;

export type VcsBranchQuery = Pick<BranchSuggestionsRequest, "query" | "limit" | "refMode">;
export interface VcsBranch {
  name: string;
  committerDate: number;
  hasLocal: boolean;
  hasRemote: boolean;
  localAhead?: number;
  localBehind?: number;
}

export interface VcsHistory {
  baseRef: string | null;
  commits: Array<CheckoutCommit & { isOnBase: boolean }>;
}

export interface VcsCheckout {
  /** Absolute root of this working copy. */
  root: string;
  /** Forge registry identifier, when the provider knows the review service. */
  forge?: string;
}

export type VcsWorkingCopyState = "connected" | "disconnected" | "missing";

export interface VcsWorkingCopyCreateOptions {
  path: string;
  branch: string;
  /** Omitted when checking out an existing branch. */
  baseRef?: string;
  untrusted: boolean;
}

export interface VcsProviderRegistration {
  /** Inspect provider-owned state, including copies whose directory is unmounted. */
  workingCopyState?(root: string, path: string): VcsWorkingCopyState | Promise<VcsWorkingCopyState>;
  createWorkingCopy?(root: string, options: VcsWorkingCopyCreateOptions): void | Promise<void>;
  /** Refuse protected copies and any deletion that would lose local work. */
  deleteWorkingCopy?(root: string, path: string): void | Promise<void>;
  /** Reattach the existing copy in place, preserving its branch and files. */
  reconnectWorkingCopy?(root: string, path: string): void | Promise<void>;
  /** Return null for directories outside this provider's working copies. */
  detect(cwd: string): VcsCheckout | null | Promise<VcsCheckout | null>;
  status?(root: string): WorkspaceVcsStatus | Promise<WorkspaceVcsStatus>;
  discard?(root: string, paths: string[]): void | Promise<void>;
  setStaged?(root: string, paths: string[], staged: boolean): void | Promise<void>;
  commit?(root: string, options: { message: string; addAll: boolean }): void | Promise<void>;
  push?(root: string): void | Promise<void>;
  pull?(root: string): void | Promise<void>;
  switchBranch?(
    root: string,
    branch: string,
  ): { source: "local" | "remote" } | Promise<{ source: "local" | "remote" }>;
  renameBranch?(
    root: string,
    branch: string,
  ): { currentBranch: string } | Promise<{ currentBranch: string }>;
  commitFile?(
    root: string,
    revision: string,
    path: string,
  ): ParsedDiffFile | null | Promise<ParsedDiffFile | null>;
  history?(root: string): VcsHistory | Promise<VcsHistory>;
  branches?(root: string, options: VcsBranchQuery): VcsBranch[] | Promise<VcsBranch[]>;
  diff?(root: string, comparison: VcsComparison): ParsedDiffFile[] | Promise<ParsedDiffFile[]>;
}
