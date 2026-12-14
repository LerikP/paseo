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
  /** Absolute checkout root recognized by detect and used for VCS operations. */
  root: string;
  /** Forge registry identifier, when the provider knows the review service. */
  forge?: string;
}

export type VcsWorkingCopyState = "connected" | "disconnected" | "missing";

export interface VcsWorkingCopyProject {
  /** Absolute checkout directory to open, at or below the assigned working copy path. */
  projectRoot: string;
}

export type VcsWorkingCopyInspection =
  | VcsWorkingCopyState
  | (VcsWorkingCopyProject & { state: "connected" | "disconnected" });

export interface VcsWorkingCopyCreateOptions {
  /** Assigned location of the whole copy, also passed to inspect, delete, and reconnect. */
  path: string;
  /** Exact project directory selected in the source checkout. */
  sourceProjectDirectory?: string;
  branch: string;
  /** Omitted when checking out an existing branch. */
  baseRef?: string;
  untrusted: boolean;
}

export interface VcsProviderRegistration {
  /** Absolute parent for new working copies. Paseo uses the slug without a UUID and rejects collisions. */
  workingCopyRoot?: string;
  /** Inspect provider-owned state, including copies whose directory is unmounted. */
  workingCopyState?(
    root: string,
    path: string,
  ): VcsWorkingCopyInspection | Promise<VcsWorkingCopyInspection>;
  createWorkingCopy?(
    root: string,
    options: VcsWorkingCopyCreateOptions,
  ): void | VcsWorkingCopyProject | Promise<void | VcsWorkingCopyProject>;
  /** Refuse protected copies and any deletion that would lose local work. */
  deleteWorkingCopy?(root: string, path: string): void | Promise<void>;
  /** Reattach the existing copy in place, preserving its branch and files. */
  reconnectWorkingCopy?(root: string, path: string): void | Promise<void>;
  /** Return null for directories outside this provider's working copies. */
  /** Validate a user-selected project boundary. Return the canonical project root used for operations. */
  openProject?(cwd: string, projectRoot: string): VcsCheckout | null | Promise<VcsCheckout | null>;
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
