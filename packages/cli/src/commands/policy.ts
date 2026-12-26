import path from "node:path";
import { Command } from "commander";
import {
  getManagedPolicy,
  readPolicyDocument,
  policySources,
  policySummary,
  type ManagedPolicy,
} from "@getpaseo/server/managed-policy";
import { withOutput, type CommandOptions } from "../output/index.js";
import { addJsonOption, addLocalDaemonOptions } from "../utils/command-options.js";
import { connectToDaemon } from "../utils/client.js";

function result(data: Record<string, unknown>) {
  return {
    type: "single" as const,
    data,
    schema: {
      idField: () => "policy",
      columns: [],
      renderHuman: () => JSON.stringify(data, null, 2),
    },
  };
}

function effective(policy: ManagedPolicy | null) {
  const rules = policy?.rules;
  const providers =
    rules?.providers &&
    Object.fromEntries(
      Object.entries(rules.providers).map(([id, rule]) => [
        id,
        {
          executable: rule.command?.[0],
          environmentKeys: Object.keys(rule.env ?? {}),
          models: rule.models,
        },
      ]),
    );
  return {
    policy: policySummary(policy),
    restrictions: [
      {
        source: "Paseo Local",
        values: {
          remoteHosts: [],
          direct: "loopback",
          ssh: false,
          relay: false,
          automaticUpdates: false,
          push: false,
        },
      },
      ...(policy
        ? [
            {
              source: policy.source,
              values: {
                providers,
                plugins: rules?.plugins,
                pluginRegistry: rules?.pluginRegistry,
                mcpServers: rules?.mcpServers,
              },
            },
          ]
        : []),
    ],
  };
}

export function policyCommand(): Command {
  const command = new Command("policy").description(
    "Inspect machine policy or validate an administrator's file",
  );
  addJsonOption(
    addLocalDaemonOptions(
      command
        .command("validate <file>")
        .description("Validate JSON or a macOS policy plist without installing it"),
    ),
  ).action(
    withOutput(async (file: string, _options: CommandOptions, _command: Command) => {
      const source = path.resolve(file);
      return result({
        valid: true,
        ...effective(readPolicyDocument(source)),
      });
    }),
  );
  addJsonOption(
    addLocalDaemonOptions(
      command.command("show").description("Show the effective machine policy and sources"),
    ),
  )
    .option("--running", "Compare with the running local daemon")
    .action(
      withOutput(async (options: CommandOptions, _command: Command) => {
        const policy = getManagedPolicy();
        const data = { ...effective(policy), searchOrder: policySources(process.platform) };
        if (!options.running) return result(data);
        const client = await connectToDaemon({ target: options.daemonTarget, timeout: 3000 });
        try {
          const running = client.getLastServerInfoMessage()?.managedPolicy;
          if (running === undefined) throw new Error("Update the daemon to inspect managed policy");
          return result({
            ...data,
            running,
            restartRequired:
              running?.fingerprint !== policy?.fingerprint || running?.source !== policy?.source,
          });
        } finally {
          await client.close();
        }
      }),
    );
  return command;
}
