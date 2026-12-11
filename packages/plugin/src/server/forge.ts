/** The panel uses the plugin manifest ID as the forge ID. */
export interface ForgePullRequest {
  number: number;
  url: string;
  title: string;
  state: "open" | "closed" | "merged";
  isDraft?: boolean;
  baseRefName: string;
  headRefName: string;
}

export interface ForgeProviderRegistration {
  /** Return null when the checkout branch has no pull request. */
  getCurrentPullRequest(input: {
    cwd: string;
    head: string;
  }): ForgePullRequest | null | Promise<ForgePullRequest | null>;
  createPullRequest?(input: {
    cwd: string;
    head: string;
    base: string;
    title: string;
    body?: string;
  }): { number: number; url: string } | Promise<{ number: number; url: string }>;
}
