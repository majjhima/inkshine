import type { HostConnectionState } from "@inkshine/contracts";
import { describe, expect, it } from "vitest";
import { describeActiveHost } from "../src/lib/host-label.ts";

describe("describeActiveHost", () => {
  it("defaults gracefully to connected local filesystem when connectionState is undefined", () => {
    expect(describeActiveHost(undefined)).toEqual({
      label: "Local filesystem",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost(undefined, true)).toEqual({
      label: "Local filesystem",
      badge: "SSH Host: On",
      status: "connected",
      statusLabel: "Connected",
    });
  });

  it("describes local mode with and without remoteHostEnabled", () => {
    const state: HostConnectionState = { mode: "local", status: "connected" };

    expect(describeActiveHost(state, false)).toEqual({
      label: "Local filesystem",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost(state, true)).toEqual({
      label: "Local filesystem",
      badge: "SSH Host: On",
      status: "connected",
      statusLabel: "Connected",
    });
  });

  it("describes local-saf and termux modes without the local SSH host badge", () => {
    expect(describeActiveHost({ mode: "local-saf", status: "connected" }, true)).toEqual({
      label: "Android Folder (SAF)",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost({ mode: "termux", status: "connected" }, true)).toEqual({
      label: "Termux (Local Host)",
      status: "connected",
      statusLabel: "Connected",
    });
  });

  it("describes ssh mode with, without, and with blank sshTarget", () => {
    expect(
      describeActiveHost({ mode: "ssh", status: "connected", sshTarget: "dev@box:22" }, true),
    ).toEqual({
      label: "SSH — dev@box:22",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost({ mode: "ssh", status: "connected" })).toEqual({
      label: "SSH Remote",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost({ mode: "ssh", status: "connected", sshTarget: "   " })).toEqual({
      label: "SSH Remote",
      status: "connected",
      statusLabel: "Connected",
    });
  });

  it("describes remote mode with, without, and with blank serverUrl", () => {
    expect(
      describeActiveHost(
        { mode: "remote", status: "connected", serverUrl: "https://host.example.ts.net" },
        true,
      ),
    ).toEqual({
      label: "Remote Host — https://host.example.ts.net",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost({ mode: "remote", status: "connected" })).toEqual({
      label: "Remote Host",
      status: "connected",
      statusLabel: "Connected",
    });

    expect(describeActiveHost({ mode: "remote", status: "connected", serverUrl: "  " })).toEqual({
      label: "Remote Host",
      status: "connected",
      statusLabel: "Connected",
    });
  });

  it("maps all four connection statuses to friendly labels", () => {
    const cases: Array<{
      status: HostConnectionState["status"];
      statusLabel: string;
    }> = [
      { status: "connected", statusLabel: "Connected" },
      { status: "connecting", statusLabel: "Connecting…" },
      { status: "error", statusLabel: "Error" },
      { status: "disconnected", statusLabel: "Disconnected" },
    ];

    for (const { status, statusLabel } of cases) {
      expect(describeActiveHost({ mode: "ssh", status })).toEqual({
        label: "SSH Remote",
        status,
        statusLabel,
      });
    }
  });

  it("includes trimmed detail when present and omits unset or blank detail", () => {
    expect(
      describeActiveHost({
        mode: "ssh",
        status: "error",
        sshTarget: "user@host",
        detail: "  Connection refused  ",
      }),
    ).toEqual({
      label: "SSH — user@host",
      detail: "Connection refused",
      status: "error",
      statusLabel: "Error",
    });

    expect(
      describeActiveHost({
        mode: "remote",
        status: "disconnected",
        detail: "   ",
      }),
    ).toEqual({
      label: "Remote Host",
      status: "disconnected",
      statusLabel: "Disconnected",
    });
  });
});
