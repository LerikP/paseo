import type { WorkspaceDescriptorPayload } from "@getpaseo/protocol/messages";

interface Checkout {
  isGit: boolean;
  vcs?: WorkspaceDescriptorPayload["vcs"];
}

export function supportsCheckoutOperation(checkout: Checkout | null, operation: string): boolean {
  return checkout?.isGit === true || checkout?.vcs?.capabilities?.includes(operation) === true;
}

export function getProviderForge(checkout: Checkout | null | undefined): string | undefined {
  return checkout?.vcs?.forge;
}

export function canQueryCheckoutForge(checkout: Checkout | null | undefined): boolean {
  return checkout?.isGit === true || Boolean(getProviderForge(checkout));
}
