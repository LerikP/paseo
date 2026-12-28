import type { VcsProviderRegistration } from "@getpaseo/plugin/server";
import type { GitOperationResult } from "../../utils/checkout-git.js";

export interface CheckoutCommands {
  discard(paths: string[]): Promise<void>;
  setStaged(paths: string[], staged: boolean): Promise<void>;
  commit(options: { message: string; addAll: boolean }): Promise<void | GitOperationResult>;
  push(options?: { forceWithLease?: boolean }): Promise<void | GitOperationResult>;
  pull(options?: { rebase?: boolean }): Promise<void | GitOperationResult>;
}

export function bindCheckoutCommands(
  cwd: string,
  provider: Required<Pick<VcsProviderRegistration, "discard" | "setStaged">> & {
    [K in "commit" | "push" | "pull"]: (
      root: string,
      ...args: Parameters<CheckoutCommands[K]>
    ) => void | ReturnType<CheckoutCommands[K]>;
  },
): CheckoutCommands {
  return {
    discard: async (paths) => provider.discard(cwd, paths),
    setStaged: async (paths, staged) => provider.setStaged(cwd, paths, staged),
    commit: async (options) => provider.commit(cwd, options),
    push: async (options) => provider.push(cwd, options),
    pull: async (options) => provider.pull(cwd, options),
  };
}
