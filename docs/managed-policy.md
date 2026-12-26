# Machine policy for Paseo Local

Use one device-wide policy per machine. It applies to Desktop, managed daemons and foreground deployments. The [build restrictions](../SECURITY.md#local-only-fork) always win. Direct daemon connections are local only. The remote host list is empty and policy cannot enable SSH, relay, push or automatic updates.

## Deploy

Use UTF-8 JSON. Start with this example on Linux or macOS and replace the paths and IDs with values for your deployment. Keep credentials out of the file. The daemon user must be able to read it.

```json
{
  "version": 1,
  "organization": "Example Engineering",
  "reason": "Use the approved developer tools. Contact IT for changes.",
  "providers": {
    "codex": {
      "command": ["/opt/company/bin/codex"],
      "env": { "HTTPS_PROXY": "https://proxy.example.org" },
      "models": ["gpt-5.4"]
    }
  },
  "mcpServers": [
    { "type": "stdio", "command": "/opt/company/bin/docs", "args": ["read"] },
    { "type": "http", "url": "https://tools.example.org/mcp" }
  ],
  "pluginRegistry": "https://plugins.example.org",
  "plugins": {
    "worktree-include": { "builtin": true },
    "docs": { "directory": "/opt/company/plugins/docs" },
    "weather": { "listing": "company/weather", "package": "@company/weather", "version": "1.2.3" }
  }
}
```

1. Run `paseo-local policy validate ./policy.json` on the target OS. Validation checks the document only. Verify executable paths, service access and file permissions separately.
2. Install the file atomically at the machine location below. Protect the file, its parent directories and any executable or directory it names from user writes. Do not use symlinks.
3. Restart the affected daemon after installing, replacing or removing a policy. Each process reads a single snapshot. Reloading user settings or changing `PASEO_HOME` leaves it in force.
4. Run `paseo-local policy show --running --json` to compare the installed file with the daemon. Use `--home` to select a local daemon. Check `restartRequired`, the source and the SHA-256 fingerprint of the original JSON text, including whitespace. Settings shows the active source, organization and reason.

| Platform             | Location                                                        | Protection                                                                                            |
| -------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| macOS device profile | `/Library/Managed Preferences/local.paseo.desktop.policy.plist` | Device-scoped managed preferences, root owned                                                         |
| macOS file           | `/Library/Application Support/Paseo Local/policy.json`          | Root owned, directories 0755, file 0644                                                               |
| Linux                | `/etc/paseo-local/policy.json`                                  | Root owned, directories 0755, file 0644                                                               |
| Windows              | `C:\Program Files\Paseo Local\policy.json`                      | Keep the Program Files ACL. Grant users read access and restrict writes to administrators and SYSTEM. |

On macOS, set the string key `ManagedPolicy` in the `local.paseo.desktop.policy` domain to the complete JSON text. Use a device profile. To check a staged plist, run `paseo-local policy validate ./local.paseo.desktop.policy.plist`. The device profile takes precedence over the JSON file. The two documents never merge.

The daemon checks ownership and mode bits on Unix, allowing the macOS admin group to write. On Windows the installer must enforce the ACL. Only a missing file permits a lower-priority source. An unreadable, malformed or unsupported document stops startup. Run `paseo-local policy show --json` without a daemon to diagnose the installed policy and see which source locks each group. If no policy exists, only build restrictions apply.

## Choose restrictions

Omit a section to leave it under user control. An empty `providers` or `plugins` object disables that entire category. An empty `mcpServers` array blocks all external MCP servers supplied through Paseo. Unknown fields and versions are rejected.

- **Providers.** List built-in IDs (`claude`, `codex`, `copilot`, `opencode`, `pi`, `omp`). A managed list replaces user provider definitions, including custom and plugin providers. Pin an absolute executable and arguments with `command` for providers that launch a CLI. Pin provider-specific endpoint settings through `env` or a managed provider configuration. Without a command the provider uses its usual launch mechanism. Managed sessions reject provider options and plugin launch wrappers.
- **Models.** Use concrete IDs. The first entry is the default. Omit `models` to let an approved provider supply its catalog. Sessions saved with disallowed settings must use approved settings before they can resume.
- **MCP.** Match a stdio executable and ordered arguments, or an exact HTTPS URL and transport (`http` or `sse`). Additional environment variables and headers are refused. This includes plugin contributions. Paseo's internal tools and its [own MCP listener](mcp-server.md) are separate.
- **Plugins.** Allow a bundled plugin, a canonical directory, or a reviewed npm listing with an exact package and version. A listing requires an HTTPS `pluginRegistry`. Without a registry a managed plugin list blocks registry access. Direct Git and npm installs are disabled under this policy. Approving a plugin does not turn it on. To change versions, deploy the revised policy and reinstall the plugin.

## Network and trust boundaries

The fork's [service inventory](../SECURITY.md#local-only-fork) covers built-in network features. Manual speech downloads, repository integrations, registry browsing, package downloads and allowed MCP endpoints can still use the network. The plugin registry selects listings. Configure npm and network access separately for package downloads and dependencies.

Protect the installation and plugin files with OS controls. Registry checks cover the reviewed artifact at install time and the recorded source and revision at startup. They cannot establish the integrity of a user-writable plugin tree. Prefer administrator-owned directories when you require immutable code. [Plugins](plugins.md) run with the user's privileges.

Provider-native configuration, MCP discovery outside Paseo, provider networking and telemetry remain under each provider's control. Use provider policies and OS network controls for those boundaries. A machine policy governs this Paseo build and cannot prevent a user from running other software.
