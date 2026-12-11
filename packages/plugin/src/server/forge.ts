import type {
  ForgeDiscussionPage,
  ForgeMergeMethod,
  ForgeReviewAction,
} from "@getpaseo/protocol/messages";
export type { ForgeDiscussionPage, ForgeMergeMethod } from "@getpaseo/protocol/messages";

type Result<T> = T | Promise<T>;
interface ReviewTarget {
  cwd: string;
  prNumber: number;
}
type Command<K extends ForgeReviewAction["kind"]> = ReviewTarget &
  Omit<Extract<ForgeReviewAction, { kind: K }>, "kind">;
type MergeCommand = ReviewTarget & { method?: ForgeMergeMethod; iterationId?: string };

export interface ForgeCheck {
  name: string;
  status: "pending" | "success" | "failure" | "cancelled" | "skipped";
  url: string | null;
  checkRunId?: number;
  workflow?: string;
  duration?: string;
}

export interface ForgeCheckDetails {
  checkRunId: number;
  name: string;
  url?: string | null;
  output?: { title?: string; summary?: string; text?: string };
}

/** The panel uses the plugin manifest ID as the forge ID. */
export interface ForgePullRequest {
  number: number;
  url: string;
  title: string;
  state: "open" | "closed" | "merged";
  isDraft?: boolean;
  iterationId?: string;
  hasUnpublishedChanges?: boolean;
  autoMergeEnabled?: boolean;
  /** null or absent means unavailable. An empty array means the forge reports no checks. */
  checks?: ForgeCheck[] | null;
  reviewDecision?: "approved" | "changes_requested" | "pending" | null;
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  baseRefName: string;
  headRefName: string;
}

export interface ForgeProviderRegistration {
  /** Return null when the checkout branch has no pull request. */
  getCurrentPullRequest(input: {
    cwd: string;
    head: string;
  }): ForgePullRequest | null | Promise<ForgePullRequest | null>;
  getCheckDetails?(input: ReviewTarget & { checkRunId: number }): Result<ForgeCheckDetails>;
  supportsDraftCreation?: boolean;
  publish?(input: Command<"publish">): Result<void>;
  /** Omit the list when the service chooses the method. */
  mergeMethods?: ForgeMergeMethod[];
  merge?(input: MergeCommand): Result<void>;
  autoMergeMethods?: ForgeMergeMethod[];
  enableAutoMerge?(input: MergeCommand): Result<void>;
  disableAutoMerge?(input: ReviewTarget): Result<void>;
  listThreads?(input: ReviewTarget & { cursor?: string }): Result<ForgeDiscussionPage>;
  comment?(input: Command<"comment">): Result<void>;
  reply?(input: Command<"reply">): Result<void>;
  resolve?(input: Command<"resolve">): Result<void>;
  createPullRequest?(input: {
    cwd: string;
    head: string;
    base: string;
    title: string;
    body?: string;
    draft?: boolean;
  }): { number: number; url: string } | Promise<{ number: number; url: string }>;
}
