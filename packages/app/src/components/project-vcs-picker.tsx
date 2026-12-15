import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useFetchQuery } from "@/data/query";
import { useMutation } from "@tanstack/react-query";
import { FormTextInput, Field } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { ProjectVcsSelection } from "@getpaseo/protocol/messages";

export interface ProjectVcsDraft {
  providerId?: string;
  projectRoot?: string;
}
const EMPTY_DRAFT: ProjectVcsDraft = {};
interface FieldsProps {
  draft: ProjectVcsDraft;
  onChange: (draft: ProjectVcsDraft) => void;
  folder: string;
  disabled?: boolean;
}

function useVcsOptions(serverId: string, projectId?: string) {
  const available = useHostFeature(serverId, "projectVcsSelection");
  const client = useHostRuntimeClient(serverId);
  const query = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 0,
    queryKey: ["project-vcs", serverId, projectId ?? null],
    enabled: available && !!client,
    queryFn: async () => {
      if (!client) throw new Error("Host unavailable");
      const result = await client.getProjectVcs(projectId);
      if (result.error) throw new Error(result.error);
      return result;
    },
  });
  return { available, client, query };
}

function Fields({
  providers,
  draft,
  onChange,
  folder,
  disabled,
}: FieldsProps & { providers: { id: string; label: string }[] }) {
  const { t } = useTranslation();
  const auto = t("settings.project.vcs.auto");
  const options = useMemo(
    () => [
      { id: "", label: auto, value: "" },
      ...providers.map((provider) => ({ ...provider, value: provider.id })),
    ],
    [providers, auto],
  );
  const id = draft.providerId ?? "";
  const available = options.find((item) => item.value === id);
  const display = useMemo(() => ({ label: available?.label ?? id }), [available?.label, id]);
  const changeProvider = useCallback(
    (value: string) => onChange({ ...draft, providerId: value || undefined }),
    [draft, onChange],
  );
  const changeRoot = useCallback(
    (projectRoot: string) => onChange({ ...draft, projectRoot }),
    [draft, onChange],
  );
  return (
    <View style={styles.fields}>
      <SelectField
        label={t("settings.project.vcs.provider")}
        placeholder={auto}
        emptyText={t("common.empty.noResults")}
        options={options}
        value={id}
        selectedDisplay={display}
        onChange={changeProvider}
        disabled={disabled}
        error={!available ? t("settings.project.vcs.unavailable", { id }) : null}
        triggerTestID="project-vcs-provider"
      />
      {id ? (
        <Field label={t("settings.project.vcs.root")}>
          <FormTextInput
            style={styles.path}
            initialValue={draft.projectRoot ?? ""}
            placeholder={folder}
            onChangeText={changeRoot}
            editable={!disabled}
            autoCapitalize="none"
            autoCorrect={false}
            testID="project-vcs-root"
          />
        </Field>
      ) : null}
    </View>
  );
}

export function ProjectVcsPicker({ serverId, ...fields }: FieldsProps & { serverId: string }) {
  const { available, query } = useVcsOptions(serverId);
  if (!available) return null;
  if (query.error) return <Alert variant="error" title={query.error.message} />;
  return query.data ? <Fields {...fields} providers={query.data.providers} /> : null;
}

export function ProjectVcsSettings({
  serverId,
  projectId,
  folder,
}: {
  serverId: string;
  projectId: string;
  folder: string;
}) {
  const { t } = useTranslation();
  const { available, client, query } = useVcsOptions(serverId, projectId);
  const [draft, setDraft] = useState<ProjectVcsDraft | null>(null);
  const save = useMutation({
    mutationFn: async (selection: ProjectVcsSelection | null) => {
      if (!client) throw new Error("Host unavailable");
      await client.setProjectVcs(projectId, selection);
      await query.refetch();
      setDraft(null);
    },
  });
  const current = draft ?? query.data?.selection ?? EMPTY_DRAFT;
  const { mutate } = save;
  const submit = useCallback(
    () =>
      mutate(
        current.providerId
          ? {
              providerId: current.providerId,
              projectRoot: current.projectRoot?.trim() || folder,
            }
          : null,
      ),
    [mutate, current, folder],
  );
  const saveButton = useMemo(
    () => (
      <Button
        testID="project-vcs-save"
        size="sm"
        variant="default"
        disabled={!draft || save.isPending}
        loading={save.isPending}
        onPress={submit}
      >
        {t("common.actions.save")}
      </Button>
    ),
    [draft, save.isPending, submit, t],
  );
  if (!available || (!query.data && !query.error)) return null;
  return (
    <SettingsSection title={t("settings.project.vcs.title")} trailing={saveButton}>
      {query.error ? (
        <Alert variant="error" title={query.error.message} />
      ) : (
        <Fields
          providers={query.data?.providers ?? []}
          draft={current}
          folder={folder}
          onChange={setDraft}
          disabled={save.isPending}
        />
      )}
      {save.error ? <Alert variant="error" title={save.error.message} /> : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing[4] },
  path: { fontFamily: theme.fontFamily.mono, fontSize: theme.fontSize.sm },
}));
