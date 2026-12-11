import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import type { CommandCenterContribution } from "./contributions";
import { useCommandCenterActions } from "./provider";

export function useWorkingCopyActions(serverId: string | null, workspaceId: string | null) {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useHostFeature(serverId, "vcsWorkingCopies");
  const client = useHostRuntimeClient(serverId ?? "");
  const copy = useWorkspaceFields(serverId, workspaceId, (workspace) => ({
    root: workspace.workspaceKind === "worktree" ? workspace.vcs?.root : undefined,
    operations: workspace.vcs?.capabilities,
  }));
  const pending = useRef(false);
  const actions = useMemo((): CommandCenterContribution[] => {
    if (
      !supported ||
      !copy?.root ||
      !copy.operations?.includes("workingCopyState") ||
      !client ||
      !workspaceId
    )
      return [];
    const root = copy.root;
    return (["deleteWorkingCopy", "reconnectWorkingCopy"] as const)
      .filter((operation) => copy.operations?.includes(operation))
      .map((operation) => {
        const deleting = operation === "deleteWorkingCopy";
        const title = t(
          deleting ? "workspace.workingCopy.delete" : "workspace.workingCopy.reconnect",
        );
        return {
          id: `workspace:${operation}`,
          group: "workspace",
          groupRank: -1,
          rank: 101,
          visibility: "query",
          keywords: [title, "working copy", "worktree"],
          presentation: {
            kind: "action",
            title,
            subtitle: root,
            sectionTitle: t("workspace.header.actions.workspaceActions"),
          },
          run: async () => {
            if (pending.current) return;
            pending.current = true;
            let dismiss: (() => void) | undefined;
            try {
              if (
                deleting &&
                !(await confirmDialog({
                  title,
                  message: t("workspace.workingCopy.confirmDelete", { path: root }),
                  confirmLabel: title,
                  cancelLabel: t("common.actions.cancel"),
                  destructive: true,
                }))
              )
                return;
              dismiss = toast.show(t("common.states.loading"));
              if (deleting) {
                const result = await client.archiveWorkspace(workspaceId, undefined, {
                  deleteWorkingCopy: true,
                });
                if (result.error || !result.removedDirectory)
                  throw new Error(
                    result.error ??
                      result.directoryLeftBehind?.reason ??
                      t("sidebar.workspace.toasts.archiveFailed"),
                  );
              } else {
                await client.restoreWorkspace(workspaceId);
                toast.show(t("workspace.workingCopy.connected"), { variant: "success" });
              }
            } catch (error) {
              toast.error(toErrorMessage(error));
            } finally {
              dismiss?.();
              pending.current = false;
            }
          },
        };
      });
  }, [client, copy, supported, t, toast, workspaceId]);
  useCommandCenterActions({
    sourceId: "workspace-working-copy",
    enabled: actions.length > 0,
    actions,
  });
}
