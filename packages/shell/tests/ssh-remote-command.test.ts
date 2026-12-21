import { describe, expect, it } from "vitest";
import {
  buildAuthorizedKeysEntry,
  buildPosixLaunchCommand,
  buildWindowsCmdLaunchCommand,
  escapeAuthorizedKeysCommand,
} from "../src/ssh-remote-command.ts";

describe("ssh-remote-command authorized_keys helpers", () => {
  it("escapes backslashes before double quotes and rejects control breaks", () => {
    expect(escapeAuthorizedKeysCommand('a\\"b\\c')).toBe('a\\\\\\"b\\\\c');
    expect(() => escapeAuthorizedKeysCommand("echo hi\n")).toThrow();
    expect(() => escapeAuthorizedKeysCommand("echo hi\r")).toThrow();
    expect(() => escapeAuthorizedKeysCommand("echo hi\0")).toThrow();
  });

  it("builds restricted authorized_keys entry for posix and windows", () => {
    const pubKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest inkshine-desktop";
    const expectedPosixCmd = escapeAuthorizedKeysCommand(buildPosixLaunchCommand(null));
    const expectedPosixEntry = `restrict,port-forwarding,permitopen="127.0.0.1:*",command="${expectedPosixCmd}" ${pubKey}`;

    const defaultEntry = buildAuthorizedKeysEntry(`  ${pubKey}\n`);
    expect(defaultEntry).toBe(expectedPosixEntry);
    expect(buildAuthorizedKeysEntry(pubKey, "posix")).toBe(expectedPosixEntry);
    expect(
      defaultEntry.startsWith('restrict,port-forwarding,permitopen="127.0.0.1:*",command="'),
    ).toBe(true);
    expect(defaultEntry.endsWith(`" ${pubKey}`)).toBe(true);
    expect(defaultEntry).not.toContain("\n");
    expect(defaultEntry).not.toContain("\r");
    expect(defaultEntry).not.toContain("\0");
    expect(defaultEntry).not.toContain("SSH_ORIGINAL_COMMAND");
    expect(defaultEntry).not.toContain("--workspace");
    expect(defaultEntry).toContain(
      "--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready",
    );
    expect(defaultEntry).toContain('"$HOME/.local/bin/inkshine-host"'.replace(/"/g, '\\"'));

    const windowsEntry = buildAuthorizedKeysEntry(pubKey, "windows");
    const expectedWinCmd = escapeAuthorizedKeysCommand(buildWindowsCmdLaunchCommand(null));
    expect(windowsEntry).toBe(
      `restrict,port-forwarding,permitopen="127.0.0.1:*",command="${expectedWinCmd}" ${pubKey}`,
    );
    expect(windowsEntry).toContain('\\"%USERPROFILE%\\\\.local\\\\bin\\\\inkshine-host.cmd\\"');
    expect(windowsEntry).not.toContain("\n");
    expect(windowsEntry).not.toContain("\r");
    expect(windowsEntry).not.toContain("\0");
    expect(windowsEntry).not.toContain("SSH_ORIGINAL_COMMAND");
    expect(windowsEntry).not.toContain("--workspace");
    expect(windowsEntry.endsWith(`" ${pubKey}`)).toBe(true);
  });

  it("rejects blank, multiline, and NUL public keys", () => {
    expect(() => buildAuthorizedKeysEntry("   ")).toThrow();
    expect(() => buildAuthorizedKeysEntry("ssh-ed25519 AAAA\nssh-ed25519 BBBB")).toThrow();
    expect(() => buildAuthorizedKeysEntry("ssh-ed25519 AAAA\rfoo")).toThrow();
    expect(() => buildAuthorizedKeysEntry("ssh-ed25519 AAAA\0")).toThrow();
  });
});
