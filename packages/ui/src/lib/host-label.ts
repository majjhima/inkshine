import type { HostConnectionState } from "@inkshine/contracts";

export interface ActiveHostDescription {
  readonly label: string;
  readonly detail?: string;
  readonly badge?: string;
  readonly status: HostConnectionState["status"];
  readonly statusLabel: string;
}

const STATUS_LABELS: Record<HostConnectionState["status"], string> = {
  connected: "Connected",
  connecting: "Connecting…",
  error: "Error",
  disconnected: "Disconnected",
};

export function describeActiveHost(
  connectionState: HostConnectionState | undefined,
  remoteHostEnabled = false,
): ActiveHostDescription {
  const mode = connectionState?.mode ?? "local";
  const status = connectionState?.status ?? "connected";
  const statusLabel = STATUS_LABELS[status];
  const detail = connectionState?.detail?.trim() || undefined;

  let label: string;
  let badge: string | undefined;

  switch (mode) {
    case "local": {
      label = "Local filesystem";
      if (remoteHostEnabled) {
        badge = "SSH Host: On";
      }
      break;
    }
    case "local-saf": {
      label = "Android Folder (SAF)";
      break;
    }
    case "termux": {
      label = "Termux (Local Host)";
      break;
    }
    case "ssh": {
      const target = connectionState?.sshTarget?.trim();
      label = target ? `SSH — ${target}` : "SSH Remote";
      break;
    }
    case "remote": {
      const url = connectionState?.serverUrl?.trim();
      label = url ? `Remote Host — ${url}` : "Remote Host";
      break;
    }
  }

  return {
    label,
    ...(detail ? { detail } : {}),
    ...(badge ? { badge } : {}),
    status,
    statusLabel,
  };
}
