// Build policy, independent of upstream preferences, environment and saved hosts.
export function allowUpstreamUpdates(): boolean {
  return false;
}

export function allowRemoteAccess(): boolean {
  return false;
}

export function allowAgentVoice(): boolean {
  return false;
}

export function allowBrowserAutomation(): boolean {
  return false;
}

export function isLocalDaemonHost(host: string): boolean {
  return (
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]" ||
    /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host)
  );
}

export const REMOTE_DISABLED = "Remote access is disabled in this build of Paseo.";
