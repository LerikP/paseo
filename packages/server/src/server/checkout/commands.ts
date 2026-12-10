import type { VcsProviderRegistration } from "@getpaseo/plugin/server";

export interface CheckoutCommands {
  discard(paths: string[]): Promise<void>;
  setStaged(paths: string[], staged: boolean): Promise<void>;
  commit(options: { message: string; addAll: boolean }): Promise<void>;
  push(): Promise<void>;
  pull(): Promise<void>;
}

export function bindCheckoutCommands(
  cwd: string,
  provider: Required<Pick<VcsProviderRegistration, keyof CheckoutCommands>>,
): CheckoutCommands {
  return {
    discard: async (paths) => provider.discard(cwd, paths),
    setStaged: async (paths, staged) => provider.setStaged(cwd, paths, staged),
    commit: async (options) => provider.commit(cwd, options),
    push: async () => provider.push(cwd),
    pull: async () => provider.pull(cwd),
  };
}
