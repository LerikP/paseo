import { useTranslation } from "react-i18next";
import Lock from "lucide-react-native/icons/lock";
import { Alert } from "@/components/ui/alert";
import { useSessionStore } from "@/stores/session-store";

export function ManagedPolicyNotice({
  serverId,
  section,
}: {
  serverId: string;
  section: "providers" | "plugins" | "mcpServers" | "daemon";
}) {
  const { t } = useTranslation();
  const policy = useSessionStore((state) => state.sessions[serverId]?.serverInfo?.managedPolicy);
  if (!policy || (section !== "daemon" && policy[section] === undefined)) return null;
  const lines = [policy.reason];
  if (policy.providers && (section === "providers" || section === "daemon")) {
    const providers = policy.providers.map((id) => {
      const models = policy.models?.[id];
      return models ? id + " (" + models.join(", ") + ")" : id;
    });
    lines.push(t("settings.hostSections.providers") + " · " + (providers.join(", ") || "0"));
  }
  if (policy.plugins && (section === "plugins" || section === "daemon"))
    lines.push(
      t("settings.hostSections.plugins") + " · " + (policy.plugins.join(", ") || "0"),
      policy.pluginRegistry,
    );
  if (policy.mcpServers !== undefined && (section === "mcpServers" || section === "daemon"))
    lines.push("MCP · " + policy.mcpServers);
  lines.push(policy.source);
  if (section === "daemon") lines.push("v" + policy.version + " · SHA-256 " + policy.fingerprint);
  return (
    <Alert
      icon={Lock}
      size="sm"
      title={[t("settings.host.daemon.managedPolicy"), policy.organization]
        .filter(Boolean)
        .join(" · ")}
      description={lines.filter(Boolean).join("\n")}
      testID={"managed-policy-" + section}
    />
  );
}
