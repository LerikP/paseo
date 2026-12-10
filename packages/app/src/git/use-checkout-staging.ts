import { useCallback } from "react";
import { useSessionStore } from "@/stores/session-store";
import { useToast } from "@/contexts/toast-context";
import { supportsCheckoutOperation } from "./checkout-capabilities";
import type { CheckoutStatusPayload } from "./checkout-status-cache";

export function useSupportsCheckoutStaging(serverId: string, status: CheckoutStatusPayload | null) {
  // COMPAT(checkoutStaging): added in v0.20.3, remove after 2027-06-10.
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.checkoutStaging === true,
  );
  return supported && supportsCheckoutOperation(status, "setStaged");
}

export function useSetStagedAction(
  serverId: string,
  cwd: string,
  status: CheckoutStatusPayload | null,
  uncommitted: boolean,
) {
  const client = useSessionStore((state) => state.sessions[serverId]?.client);
  const supported = useSupportsCheckoutStaging(serverId, status);
  const toast = useToast();
  const setStaged = useCallback(
    async (paths: string[], staged: boolean) => {
      if (!client) return;
      try {
        const result = await client.checkoutSetStaged(cwd, { paths, staged });
        if (result.error) toast.error(result.error.message);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    },
    [client, cwd, toast],
  );
  return supported && uncommitted ? setStaged : undefined;
}
