import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  EditorSettingsSchema,
  HostConnectionStateSchema,
  HotExitTabSchema,
  ReviewCommentSchema,
  SshAgentStatusSchema,
  SshHostProfileSchema,
  SshKeyInfoSchema,
  SshReconnectRequestSchema,
  err,
  flatMapResult,
  mapResult,
  ok,
} from "../src/index.ts";

describe("@inkshine/contracts", () => {
  it("maps and flatMaps Result values cleanly", () => {
    const r = flatMapResult(
      mapResult(ok(2), (n) => n * 3),
      (n) => (n > 5 ? ok(`v=${n}`) : err("too-small")),
    );
    expect(r).toEqual({ ok: true, value: "v=6" });
    expect(mapResult(err("boom"), (x: number) => x + 1)).toEqual({ ok: false, error: "boom" });
  });

  it("validates default EditorSettings and ReviewComment schemas", () => {
    expect(v.safeParse(EditorSettingsSchema, DEFAULT_SETTINGS).success).toBe(true);
    const commentCheck = v.safeParse(ReviewCommentSchema, {
      id: "c-1",
      schemaVersion: 1,
      projectRoot: "/repo",
      filePath: "plans/plan.md",
      context: "file",
      startLine: 4,
      endLine: 6,
      excerpt: "Use SQLite",
      excerptHash: "12345678",
      body: "Keep v1 database-free",
      status: "open",
      createdAt: "2026-11-25T23:00:00Z",
      updatedAt: "2026-11-25T23:00:00Z",
    });
    expect(commentCheck.success).toBe(true);
  });

  it("defaults fileLineEndings for legacy settings and validates per-file lineEnding fields", () => {
    const { fileLineEndings: _omitted, ...legacySettings } = DEFAULT_SETTINGS;
    const legacyParsed = v.safeParse(EditorSettingsSchema, legacySettings);
    expect(legacyParsed.success).toBe(true);
    if (legacyParsed.success) {
      expect(legacyParsed.output.fileLineEndings).toEqual({});
    }

    const withEndings = v.safeParse(EditorSettingsSchema, {
      ...DEFAULT_SETTINGS,
      fileLineEndings: {
        "/notes/win.md": "crlf",
        "/notes/unix.md": "lf",
      },
    });
    expect(withEndings.success).toBe(true);

    expect(
      v.safeParse(HotExitTabSchema, {
        filePath: "/notes/a.md",
        dirtyContent: null,
        baseHash: null,
        mode: "wysiwyg",
        cursorOffset: 0,
      }).success,
    ).toBe(true);

    expect(
      v.safeParse(HotExitTabSchema, {
        filePath: "/notes/win.md",
        dirtyContent: null,
        baseHash: null,
        mode: "raw",
        cursorOffset: 2,
        lineEnding: "crlf",
      }).success,
    ).toBe(true);
  });

  it("validates legacy and enriched SshKeyInfo and SshAgentStatus schemas", () => {
    const legacyKey = {
      id: "k-1",
      name: "id_ed25519",
      keyType: "ed25519",
      encrypted: true,
      createdAt: 1700000000000,
    };
    expect(v.safeParse(SshKeyInfoSchema, legacyKey).success).toBe(true);
    const legacyParsed = v.safeParse(SshKeyInfoSchema, legacyKey);
    if (legacyParsed.success) {
      expect(legacyParsed.output.origin).toBeUndefined();
    }
    const enrichedWithoutAuthKeys = v.safeParse(SshKeyInfoSchema, {
      ...legacyKey,
      fingerprint: "SHA256:abc",
      unlocked: true,
      unlockedUntil: 1700000900000,
      biometricEnabled: false,
      publicKey: "ssh-ed25519 AAAA test",
    });
    expect(enrichedWithoutAuthKeys.success).toBe(true);
    if (enrichedWithoutAuthKeys.success) {
      expect(enrichedWithoutAuthKeys.output.authorizedKeysEntry).toBeUndefined();
      expect(enrichedWithoutAuthKeys.output.origin).toBeUndefined();
    }

    const generatedKey = v.safeParse(SshKeyInfoSchema, {
      ...legacyKey,
      origin: "generated",
    });
    expect(generatedKey.success).toBe(true);
    if (generatedKey.success) {
      expect(generatedKey.output.origin).toBe("generated");
    }

    const importedKey = v.safeParse(SshKeyInfoSchema, {
      ...legacyKey,
      origin: "imported",
    });
    expect(importedKey.success).toBe(true);
    if (importedKey.success) {
      expect(importedKey.output.origin).toBe("imported");
    }

    expect(v.safeParse(SshKeyInfoSchema, { ...legacyKey, origin: "external" }).success).toBe(false);
    expect(v.safeParse(SshKeyInfoSchema, { ...legacyKey, origin: 123 }).success).toBe(false);

    const restrictedEntry =
      'restrict,port-forwarding,permitopen="127.0.0.1:*",command="sh -c \'...\'" ssh-ed25519 AAAA test';
    const withAuthKeys = v.safeParse(SshKeyInfoSchema, {
      ...legacyKey,
      fingerprint: "SHA256:abc",
      publicKey: "ssh-ed25519 AAAA test",
      authorizedKeysEntry: restrictedEntry,
    });
    expect(withAuthKeys.success).toBe(true);
    if (withAuthKeys.success) {
      expect(withAuthKeys.output.authorizedKeysEntry).toBe(restrictedEntry);
    }

    expect(
      v.safeParse(SshKeyInfoSchema, {
        ...legacyKey,
        authorizedKeysEntry: 123,
      }).success,
    ).toBe(false);

    expect(
      v.safeParse(SshAgentStatusSchema, {
        unlockedKeyIds: ["k-1"],
        ttlMinutes: 0,
        lockOnScreenOff: false,
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(SshAgentStatusSchema, {
        unlockedKeyIds: [],
        ttlMinutes: 1440,
        lockOnScreenOff: true,
        biometricAvailable: false,
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(SshAgentStatusSchema, {
        unlockedKeyIds: [],
        ttlMinutes: -1,
        lockOnScreenOff: false,
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(SshAgentStatusSchema, {
        unlockedKeyIds: [],
        ttlMinutes: 1441,
        lockOnScreenOff: false,
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(SshAgentStatusSchema, {
        unlockedKeyIds: [],
        ttlMinutes: 1.5,
        lockOnScreenOff: false,
      }).success,
    ).toBe(false);
  });

  it("validates legacy and reconnect-enriched HostConnectionState and SshReconnectRequest schemas", () => {
    expect(
      v.safeParse(HostConnectionStateSchema, {
        mode: "local",
        status: "connected",
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(HostConnectionStateSchema, {
        mode: "ssh",
        status: "disconnected",
        sshTarget: "alice@dev",
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(HostConnectionStateSchema, {
        mode: "ssh",
        status: "disconnected",
        sshTarget: "alice@dev:2222",
        detail: "SSH connection lost",
        sshProfileId: "prof-1",
        sshReconnectAvailable: true,
        sshDisconnectReason: "connection-lost",
        sshKeyId: "k-1",
        sshKeyName: "id_ed25519",
        sshAuthRequired: "biometric",
        sshPassphraseFallback: true,
        sshReconnectTrigger: 3,
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(HostConnectionStateSchema, {
        mode: "ssh",
        status: "disconnected",
        sshAuthRequired: "invalid-auth",
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(HostConnectionStateSchema, {
        mode: "ssh",
        status: "disconnected",
        sshDisconnectReason: "timeout",
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(HostConnectionStateSchema, {
        mode: "ssh",
        status: "disconnected",
        sshReconnectTrigger: "3",
      }).success,
    ).toBe(false);

    expect(v.safeParse(SshReconnectRequestSchema, {}).success).toBe(true);
    expect(v.safeParse(SshReconnectRequestSchema, { passphrase: "p" }).success).toBe(true);
    expect(
      v.safeParse(SshReconnectRequestSchema, {
        password: "pw",
        trustFingerprint: "SHA256:abc",
      }).success,
    ).toBe(true);
    expect(v.safeParse(SshReconnectRequestSchema, { passphrase: 123 }).success).toBe(false);
  });

  it("validates SshHostProfileSchema with and without lastWorkspace", () => {
    const legacyProfile = {
      id: "prof-1",
      name: "Dev Box",
      host: "dev.internal",
      port: 22,
      username: "alice",
    };
    const parsedLegacy = v.safeParse(SshHostProfileSchema, legacyProfile);
    expect(parsedLegacy.success).toBe(true);
    if (parsedLegacy.success) {
      expect(parsedLegacy.output.lastWorkspace).toBeUndefined();
      expect(parsedLegacy.output.remotePlatform).toBe("auto");
    }

    const withBoth = v.safeParse(SshHostProfileSchema, {
      ...legacyProfile,
      workspace: "/srv/initial",
      lastWorkspace: "/srv/recent",
    });
    expect(withBoth.success).toBe(true);
    if (withBoth.success) {
      expect(withBoth.output.workspace).toBe("/srv/initial");
      expect(withBoth.output.lastWorkspace).toBe("/srv/recent");
    }

    const withLastOnly = v.safeParse(SshHostProfileSchema, {
      ...legacyProfile,
      lastWorkspace: "/srv/only-last",
    });
    expect(withLastOnly.success).toBe(true);
    if (withLastOnly.success) {
      expect(withLastOnly.output.lastWorkspace).toBe("/srv/only-last");
    }

    expect(
      v.safeParse(SshHostProfileSchema, {
        ...legacyProfile,
        lastWorkspace: 123,
      }).success,
    ).toBe(false);
  });
});
