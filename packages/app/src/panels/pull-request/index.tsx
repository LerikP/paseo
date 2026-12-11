import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { buildWorkspaceAttachmentScopeKey } from "@/attachments/workspace-attachments-store";
import { useToast } from "@/contexts/toast-context";
import { useCheckoutGitActionsStore } from "@/git/actions-store";
import {
  PullRequestPane,
  PullRequestPaneError,
  PullRequestPaneSkeleton,
} from "@/git/pull-request-panel";
import type { UsePrPaneDataResult } from "@/git/pull-request-panel/use-data";

import { resolvePullRequestContentState } from "./state";
export {
  useWorkspacePullRequestDiscovery,
  useHasPullRequest,
  usePullRequestAutoAdd,
} from "./discovery";
export { usePullRequestData } from "./data";

export function PullRequestContent(input: {
  serverId: string;
  workspaceId?: string | null;
  cwd: string;
  prPane: UsePrPaneDataResult;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const refresh = useCheckoutGitActionsStore((state) => state.refresh);
  const onRetry = useCallback(() => {
    void refresh({ serverId: input.serverId, cwd: input.cwd }).catch((error) => {
      toast.error(error instanceof Error ? error.message : t("workspace.git.diff.failedRefresh"));
    });
  }, [input.cwd, input.serverId, refresh, t, toast]);

  if (input.prPane.data) {
    return (
      <PullRequestPane
        serverId={input.serverId}
        cwd={input.cwd}
        data={input.prPane.data}
        activityLoading={input.prPane.activityLoading}
        workspaceAttachmentScopeKey={buildWorkspaceAttachmentScopeKey({
          serverId: input.serverId,
          workspaceId: input.workspaceId,
          cwd: input.cwd,
        })}
      />
    );
  }
  const contentState = resolvePullRequestContentState(input.prPane);
  if (contentState === "error") {
    return <PullRequestPaneError onRetry={onRetry} />;
  }
  if (contentState === "loading") {
    return <PullRequestPaneSkeleton />;
  }
  return (
    <View style={styles.empty} testID="pull-request-empty-state">
      <Text style={styles.emptyTitle}>{t("panels.pullRequest.emptyTitle")}</Text>
      {input.prPane.canCreate ? (
        <CreatePullRequestButton
          serverId={input.serverId}
          cwd={input.cwd}
          canCreateDraft={input.prPane.canCreateDraft}
        />
      ) : (
        <Text style={styles.emptyDescription}>{t("panels.pullRequest.emptyDescription")}</Text>
      )}
    </View>
  );
}

function CreatePullRequestButton({
  serverId,
  cwd,
  canCreateDraft,
}: {
  serverId: string;
  cwd: string;
  canCreateDraft?: boolean;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const create = useCheckoutGitActionsStore((state) => state.createPr);
  const pending = useCheckoutGitActionsStore(
    (state) => state.getStatus({ serverId, cwd, actionId: "create-pr" }) === "pending",
  );
  const onCreate = useCallback(
    (draft: boolean) => {
      setError(null);
      void create({ serverId, cwd, draft }).catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : t("workspace.git.actions.toasts.failedCreatePr"),
        ),
      );
    },
    [create, serverId, cwd, t],
  );
  const createRegular = useCallback(() => onCreate(false), [onCreate]);
  const createDraft = useCallback(() => onCreate(true), [onCreate]);
  return (
    <>
      {error && <Alert size="sm" variant="error" description={error} />}
      <Button accessibilityRole="button" loading={pending} onPress={createRegular}>
        {t("workspace.git.actions.createPr.label")}
      </Button>
      {canCreateDraft && (
        <Button variant="secondary" disabled={pending} onPress={createDraft}>
          {t("panels.pullRequest.review.createDraft")}
        </Button>
      )}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 24,
  },
  emptyTitle: {
    color: theme.colors.foreground,
  },
  emptyDescription: {
    color: theme.colors.foregroundMuted,
  },
}));
