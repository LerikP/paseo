import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useFetchQuery, useFetchInfiniteQuery } from "@/data/query";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ForgeReviewAction, ForgeDiscussionPage } from "@getpaseo/protocol/messages";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { invalidateCheckoutGitQueriesForClient } from "@/git/query-keys";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { FormTextInput } from "@/components/ui/form-field";
import { openForgeUrl } from "@/git/open-forge-url";
import { prPaneTimelineQueryKey } from "./query-keys";
import { sectionKitStyles as styles } from "./section-kit";
import type { PrPaneData } from "./data";

interface ReviewTarget {
  serverId: string;
  cwd: string;
  data: PrPaneData;
}
const Target = createContext<ReviewTarget | null>(null);
export function PluginReviewProvider({
  serverId,
  cwd,
  data,
  children,
}: ReviewTarget & { children: ReactNode }) {
  const target = useMemo(() => ({ serverId, cwd, data }), [serverId, cwd, data]);
  return <Target value={target}>{children}</Target>;
}

function useReview(target: ReviewTarget) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(target.serverId);
  const cache = useQueryClient();
  const { serverId, cwd, data } = target;
  const address = { cwd, forge: data.forge, prNumber: data.number };
  const queryKey = [
    ...prPaneTimelineQueryKey({ serverId, cwd, prNumber: data.number }),
    data.forge,
    data.pluginReview?.iterationId,
  ];
  const write = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async (action: ForgeReviewAction) => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const result = await client.applyForgeReviewAction({ ...address, action });
      if (result.error) throw new Error(result.error.message);
    },
    onSuccess: () => invalidateCheckoutGitQueriesForClient(cache, { serverId, cwd }),
  });
  return { write, client, address, queryKey };
}

function useReviewTarget() {
  const target = useContext(Target);
  if (!target) throw new Error("Missing plugin review target");
  return target;
}

export function PluginReviewActions() {
  const target = useContext(Target);
  return target?.data.pluginReview ? (
    <ReviewActions target={target} facts={target.data.pluginReview} />
  ) : null;
}

function ReviewActions({
  target,
  facts,
}: {
  target: ReviewTarget;
  facts: NonNullable<PrPaneData["pluginReview"]>;
}) {
  const { data } = target;
  const { write } = useReview(target);
  const { t } = useTranslation();
  const iterationId = facts.iterationId;
  const { mutate } = write;
  const publish = useCallback(
    () => mutate({ kind: "publish", iterationId }),
    [mutate, iterationId],
  );
  const disable = useCallback(() => mutate({ kind: "disableAutoMerge" }), [mutate]);
  const actions = data.forgeActions ?? [];
  const open = data.state === "open" || data.state === "draft";

  return (
    <View style={styles.sectionBody}>
      {data.reviewDecision && (
        <Text style={styles.emptyText}>{t(reviewLabels[data.reviewDecision])}</Text>
      )}
      {data.mergeable && data.mergeable !== "UNKNOWN" && (
        <Text style={styles.emptyText}>
          {t(
            data.mergeable === "MERGEABLE"
              ? "panels.pullRequest.review.mergeable"
              : "panels.pullRequest.review.conflicts",
          )}
        </Text>
      )}
      {facts.autoMergeEnabled && open && (
        <Text style={styles.emptyText}>{t("workspace.git.actions.autoMerge.enabled")}</Text>
      )}
      {open &&
        actions.includes("publish") &&
        (data.state === "draft" || facts.hasUnpublishedChanges) && (
          <Button disabled={write.isPending} onPress={publish}>
            {t("panels.pullRequest.review.publish")}
          </Button>
        )}
      {open &&
        (["merge", "enableAutoMerge"] as const).map((kind) => {
          if (!actions.includes(kind) || (kind === "enableAutoMerge" && facts.autoMergeEnabled))
            return null;
          const methods = kind === "merge" ? facts.mergeMethods : facts.autoMergeMethods;
          return (methods ?? [undefined]).map((method) => (
            <MergeButton
              key={kind + (method ?? "")}
              kind={kind}
              method={method}
              iterationId={iterationId}
              pending={write.isPending}
              submit={mutate}
            />
          ));
        })}
      {open && facts.autoMergeEnabled && actions.includes("disableAutoMerge") && (
        <Button disabled={write.isPending} onPress={disable}>
          {t("panels.pullRequest.review.disable")}
        </Button>
      )}
      {write.isPending && <Text style={styles.emptyText}>{t("common.states.loading")}</Text>}
      {write.error && <Alert variant="error" description={write.error.message} />}
    </View>
  );
}

function MergeButton({
  kind,
  method,
  iterationId,
  pending,
  submit,
}: {
  kind: "merge" | "enableAutoMerge";
  method?: import("@getpaseo/protocol/messages").ForgeMergeMethod;
  iterationId?: string;
  pending: boolean;
  submit: (action: ForgeReviewAction) => void;
}) {
  const { t } = useTranslation();
  const press = useCallback(
    () => submit({ kind, method, iterationId }),
    [kind, method, iterationId, submit],
  );
  return (
    <Button disabled={pending} onPress={press}>
      {t(kind === "merge" ? "panels.pullRequest.review.merge" : "panels.pullRequest.review.enable")}
      {method ? ` (${method})` : ""}
    </Button>
  );
}

const reviewLabels = {
  approved: "workspace.git.pr.activity.approved",
  changes_requested: "workspace.git.pr.activity.requestedChanges",
  pending: "panels.pullRequest.review.pending",
} as const;

export function PluginCheckDetails({ checkRunId }: { checkRunId?: number }) {
  const target = useContext(Target);
  return checkRunId && target?.data.forgeActions?.includes("getCheckDetails") ? (
    <CheckDetails checkRunId={checkRunId} />
  ) : null;
}

function CheckDetails({ checkRunId }: { checkRunId: number }) {
  const target = useReviewTarget();
  const client = useHostRuntimeClient(target.serverId);
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const query = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 0,
    queryKey: [
      "pluginCheckDetails",
      target.serverId,
      target.cwd,
      target.data.forge,
      target.data.number,
      target.data.pluginReview?.iterationId,
      checkRunId,
    ],
    enabled: open && !!client,
    queryFn: async () => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const result = await client.checkoutForgeGetCheckDetails({
        cwd: target.cwd,
        changeRequestNumber: target.data.number,
        checkRunId,
      });
      if (!result.details)
        throw new Error(result.error?.message ?? t("workspace.git.pr.errors.statusLoadFailed"));
      return result.details;
    },
  });
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const url = query.data?.url;
  const openLink = useCallback(() => {
    if (url) void openForgeUrl(url);
  }, [url]);
  return (
    <View>
      <Button size="sm" variant="ghost" onPress={toggle}>
        {t("panels.pullRequest.review.details")}
      </Button>
      {open && query.error && <Alert variant="error" description={query.error.message} />}
      {open && query.isPending && (
        <Text style={styles.emptyText}>{t("common.states.loading")}</Text>
      )}
      {open && query.data && (
        <>
          <Text selectable style={styles.emptyText}>
            {[query.data.output?.title, query.data.output?.summary, query.data.output?.text]
              .filter(Boolean)
              .join("\n") || query.data.name}
          </Text>
          {query.data.url && (
            <Button size="sm" onPress={openLink}>
              {t("workspace.git.pr.actions.viewPullRequest")}
            </Button>
          )}
        </>
      )}
    </View>
  );
}

export function PluginDiscussion() {
  const target = useReviewTarget();
  const { write, client, address, queryKey } = useReview(target);
  const { t } = useTranslation();
  const actions = target.data.forgeActions ?? [];
  const discussion = useFetchInfiniteQuery({
    staleTimeMs: 0,
    queryKey,
    initialPageParam: undefined as string | undefined,
    enabled: !!client && actions.includes("listThreads"),
    queryFn: async ({ pageParam }): Promise<ForgeDiscussionPage> => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const result = await client.listForgeThreads({ ...address, cursor: pageParam });
      if (!result.page)
        throw new Error(result.error?.message ?? t("workspace.git.pr.errors.activityLoadFailed"));
      return result.page;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const threads = discussion.isPlaceholderData
    ? []
    : (discussion.data?.pages.flatMap((page) => page.threads) ?? []);
  const { fetchNextPage } = discussion;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  return (
    <View>
      {actions.includes("comment") && <CommentForm write={write} />}
      {write.error && <Alert variant="error" description={write.error.message} />}
      {discussion.error && <Alert variant="error" description={discussion.error.message} />}
      {discussion.isLoading && <Text style={styles.emptyText}>{t("common.states.loading")}</Text>}
      {discussion.isSuccess && threads.length === 0 && (
        <Text style={styles.emptyText}>{t("workspace.git.pr.empty.noActivity")}</Text>
      )}
      {threads.map((thread) => (
        <DiscussionThread
          key={JSON.stringify([thread.iterationId, thread.threadId])}
          thread={thread}
        />
      ))}
      {discussion.hasNextPage && (
        <Button loading={discussion.isFetchingNextPage} onPress={loadMore}>
          {t("panels.pullRequest.review.more")}
        </Button>
      )}
    </View>
  );
}

function CommentForm({
  write,
  thread,
}: {
  write: ReturnType<typeof useReview>["write"];
  thread?: ForgeDiscussionPage["threads"][number];
}) {
  const { t } = useTranslation();
  const field = useRef<EditingTextInputHandle>(null);
  const [body, setBody] = useState("");
  const { mutate } = write;
  const threadId = thread?.threadId;
  const iterationId = thread?.iterationId;
  const submit = useCallback(() => {
    const action: ForgeReviewAction = threadId
      ? { kind: "reply", threadId, iterationId, body }
      : { kind: "comment", body };
    mutate(action, {
      onSuccess: () => {
        field.current?.replaceText("");
        setBody("");
      },
    });
  }, [body, iterationId, mutate, threadId]);
  const label = t(thread ? "panels.pullRequest.review.reply" : "panels.pullRequest.review.comment");
  return (
    <>
      <FormTextInput
        ref={field}
        multiline
        numberOfLines={2}
        onChangeText={setBody}
        editable={!write.isPending}
        placeholder={label}
      />
      <Button
        disabled={!body.trim() || write.isPending}
        loading={write.isPending && write.variables.kind !== "resolve"}
        onPress={submit}
      >
        {label}
      </Button>
    </>
  );
}

function DiscussionThread({ thread }: { thread: ForgeDiscussionPage["threads"][number] }) {
  const target = useReviewTarget();
  const { write } = useReview(target);
  const { t } = useTranslation();
  const { mutate } = write;
  const actions = target.data.forgeActions ?? [];
  const { threadId, iterationId } = thread;
  const resolve = useCallback(
    () => mutate({ kind: "resolve", threadId, iterationId }),
    [mutate, threadId, iterationId],
  );
  return (
    <View style={styles.sectionBody}>
      {thread.anchor && (
        <Text selectable style={styles.emptyText}>
          {thread.anchor.path} · {thread.anchor.side} {thread.anchor.startLine}–
          {thread.anchor.endLine}
          {thread.iterationId && ` · ${thread.iterationId}`}
        </Text>
      )}
      {thread.resolved && (
        <Text style={styles.emptyText}>{t("workspace.git.pr.thread.resolved")}</Text>
      )}
      {[thread.comment, ...thread.replies].map((comment) => (
        <View key={comment.id}>
          <Text style={styles.sectionTitle}>{comment.author}</Text>
          <Text selectable style={styles.checkName}>
            {comment.body}
          </Text>
        </View>
      ))}
      {actions.includes("reply") && <CommentForm write={write} thread={thread} />}
      {!thread.resolved && actions.includes("resolve") && (
        <Button
          loading={write.isPending && write.variables.kind === "resolve"}
          disabled={write.isPending}
          onPress={resolve}
        >
          {t("panels.pullRequest.review.resolve")}
        </Button>
      )}
      {write.error && <Alert variant="error" description={write.error.message} />}
    </View>
  );
}
