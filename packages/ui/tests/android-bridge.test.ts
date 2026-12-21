import type { ExternalFileEvent, HostConnectionState, ThemePalette } from "@inkshine/contracts";
import { describe, expect, it, vi } from "vitest";
import { type AndroidNativeBridge, createAndroidHostBridge } from "../src/lib/android-bridge.ts";

describe("android-bridge", () => {
  function setupBridge(initialJson?: Record<string, unknown>) {
    const calls: Array<{ requestId: string; method: string; params: Record<string, unknown> }> = [];
    const mockWindow: Record<string, unknown> = {
      location: { origin: "https://appassets.androidplatform.net" },
    };
    const native: AndroidNativeBridge = {
      getInitialContextJson: () =>
        JSON.stringify(
          initialJson ?? {
            windowKey: "android-ws-1",
            workspaceRoot: "/notes",
            initialFiles: ["/notes/README.md"],
          },
        ),
      invoke(requestId, method, paramsJson) {
        calls.push({
          requestId,
          method,
          params: JSON.parse(paramsJson) as Record<string, unknown>,
        });
      },
    };
    const bridge = createAndroidHostBridge(native, mockWindow as never);
    return {
      bridge,
      calls,
      reply(requestId: string, ok: boolean, payload: unknown) {
        const cb = mockWindow.__inkshineAndroidCallback as (
          id: string,
          ok: boolean,
          json: string,
        ) => void;
        cb(requestId, ok, JSON.stringify(payload));
      },
      emit(channel: string, payload: unknown) {
        const ev = mockWindow.__inkshineAndroidEvent as (ch: string, json: string) => void;
        ev(channel, JSON.stringify(payload));
      },
      handleBack(): boolean {
        const fn = mockWindow.__inkshineAndroidHandleBack as () => boolean;
        return fn();
      },
    };
  }

  it("exposes initialContext, platform android, and capability flags", () => {
    const { bridge } = setupBridge();
    expect(bridge.initialContext).toEqual({
      windowKey: "android-ws-1",
      workspaceRoot: "/notes",
      initialFiles: ["/notes/README.md"],
    });
    expect(bridge.windowControls.platform).toBe("android");
    expect(bridge.windowControls.showWindowControls).toBe(false);
    expect(bridge.windowControls.supportsMultipleWindows).toBe(false);
  });

  it("forwards appVersion when provided by native initialContext", () => {
    const { bridge } = setupBridge({
      windowKey: "android-ws-1",
      workspaceRoot: "/notes",
      initialFiles: [],
      appVersion: "1.2.3",
    });
    expect(bridge.initialContext.appVersion).toBe("1.2.3");
  });

  it("resolves relative and external asset URLs cleanly", () => {
    const { bridge } = setupBridge();
    expect(bridge.workspace.resolveAssetUrl("/notes/README.md", "img/diagram.png")).toBe(
      "https://appassets.androidplatform.net/inkshine-asset/?doc=%2Fnotes%2FREADME.md&asset=img%2Fdiagram.png",
    );
    expect(bridge.workspace.resolveAssetUrl("/notes/README.md", "https://example.com/a.png")).toBe(
      "https://example.com/a.png",
    );
    expect(bridge.workspace.resolveAssetUrl("/notes/README.md", "data:image/png;base64,abc")).toBe(
      "data:image/png;base64,abc",
    );
  });

  it("dispatches RPC calls and resolves or returns IoError cleanly", async () => {
    const { bridge, calls, reply } = setupBridge();
    const treePromise = bridge.workspace.listTree("/notes");
    expect(calls[0]?.method).toBe("workspace.listTree");
    expect(calls[0]?.params).toEqual({ rootPath: "/notes" });
    reply(calls[0]?.requestId ?? "", true, { ok: true, value: [] });
    expect(await treePromise).toEqual({ ok: true, value: [] });

    const failPromise = bridge.workspace.readFile("/notes/missing.md");
    reply(calls[1]?.requestId ?? "", false, "bridge crashed");
    const failRes = await failPromise;
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.error._tag).toBe("IoError");
    }
  });

  it("forwards external, theme, connection, and flush events", async () => {
    const { bridge, calls, reply, emit } = setupBridge();
    const externalEvents: ExternalFileEvent[] = [];
    const themeEvents: ThemePalette[] = [];
    const connEvents: HostConnectionState[] = [];
    const flushed = vi.fn(async () => undefined);

    bridge.workspace.onExternalEvent((e) => externalEvents.push(e));
    bridge.theme.onPaletteChange((p) => themeEvents.push(p));
    bridge.connection?.onStateChange((s) => connEvents.push(s));
    bridge.windowControls.onFlushRequest(flushed);

    emit("external-file", { kind: "changed", filePath: "/notes/a.md" });
    emit("theme-changed", { name: "Dark", mode: "dark" });
    emit("connection-state", { mode: "termux", status: "connected" });
    emit("flush", null);

    await Promise.resolve();
    await Promise.resolve();

    expect(externalEvents).toEqual([{ kind: "changed", filePath: "/notes/a.md" }]);
    expect(themeEvents[0]?.mode).toBe("dark");
    expect(connEvents[0]).toEqual({ mode: "termux", status: "connected" });
    expect(flushed).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.method === "window.flushed")).toBe(true);
    const flushCall = calls.find((c) => c.method === "window.flushed");
    if (flushCall) reply(flushCall.requestId, true, null);
  });

  it("runs onBackRequest handlers in LIFO order and respects unsubscribe", () => {
    const { bridge, handleBack } = setupBridge();
    expect(handleBack()).toBe(false);

    const first = vi.fn(() => false);
    const second = vi.fn(() => true);
    const unsub1 = bridge.windowControls.onBackRequest?.(first);
    const unsub2 = bridge.windowControls.onBackRequest?.(second);

    expect(handleBack()).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();

    unsub2?.();
    expect(handleBack()).toBe(false);
    expect(first).toHaveBeenCalledTimes(1);
    unsub1?.();
  });

  it("dispatches SSH key agent status, config, unlock, lock, and lock-all RPCs", async () => {
    const { bridge, calls, reply } = setupBridge();
    const status = {
      unlockedKeyIds: ["k-1"],
      ttlMinutes: 15,
      lockOnScreenOff: false,
      biometricAvailable: false,
    };

    const statusPromise = bridge.connection?.getSshAgentStatus?.();
    expect(calls[0]?.method).toBe("connection.getSshAgentStatus");
    expect(calls[0]?.params).toEqual({});
    reply(calls[0]?.requestId ?? "", true, { ok: true, value: status });
    expect(await statusPromise).toEqual({ ok: true, value: status });

    const fullCfgPromise = bridge.connection?.setSshAgentConfig?.({
      ttlMinutes: 60,
      lockOnScreenOff: true,
    });
    expect(calls[1]?.method).toBe("connection.setSshAgentConfig");
    expect(calls[1]?.params).toEqual({ ttlMinutes: 60, lockOnScreenOff: true });
    reply(calls[1]?.requestId ?? "", true, {
      ok: true,
      value: { ...status, ttlMinutes: 60, lockOnScreenOff: true },
    });
    expect(await fullCfgPromise).toEqual({
      ok: true,
      value: { ...status, ttlMinutes: 60, lockOnScreenOff: true },
    });

    const partialCfgPromise = bridge.connection?.setSshAgentConfig?.({ ttlMinutes: 0 });
    expect(calls[2]?.method).toBe("connection.setSshAgentConfig");
    expect(calls[2]?.params).toEqual({ ttlMinutes: 0 });
    reply(calls[2]?.requestId ?? "", true, { ok: true, value: { ...status, ttlMinutes: 0 } });
    expect(await partialCfgPromise).toEqual({ ok: true, value: { ...status, ttlMinutes: 0 } });

    const unlockPromise = bridge.connection?.unlockSshKey?.({
      keyId: "k-1",
      passphrase: "secret",
    });
    expect(calls[3]?.method).toBe("connection.unlockSshKey");
    expect(calls[3]?.params).toEqual({ keyId: "k-1", passphrase: "secret" });
    reply(calls[3]?.requestId ?? "", true, { ok: true, value: status });
    expect(await unlockPromise).toEqual({ ok: true, value: status });

    const unlockNoPassPromise = bridge.connection?.unlockSshKey?.({ keyId: "k-2" });
    expect(calls[4]?.method).toBe("connection.unlockSshKey");
    expect(calls[4]?.params).toEqual({ keyId: "k-2" });
    reply(calls[4]?.requestId ?? "", true, { ok: true, value: status });
    expect(await unlockNoPassPromise).toEqual({ ok: true, value: status });

    const lockPromise = bridge.connection?.lockSshKey?.("k-1");
    expect(calls[5]?.method).toBe("connection.lockSshKey");
    expect(calls[5]?.params).toEqual({ keyId: "k-1" });
    reply(calls[5]?.requestId ?? "", true, {
      ok: true,
      value: { ...status, unlockedKeyIds: [] },
    });
    expect(await lockPromise).toEqual({
      ok: true,
      value: { ...status, unlockedKeyIds: [] },
    });

    const lockAllPromise = bridge.connection?.lockAllSshKeys?.();
    expect(calls[6]?.method).toBe("connection.lockAllSshKeys");
    expect(calls[6]?.params).toEqual({});
    reply(calls[6]?.requestId ?? "", true, {
      ok: true,
      value: { ...status, unlockedKeyIds: [] },
    });
    expect(await lockAllPromise).toEqual({
      ok: true,
      value: { ...status, unlockedKeyIds: [] },
    });
  });

  it("dispatches SSH key generation and biometric enable/disable RPCs", async () => {
    const { bridge, calls, reply } = setupBridge();
    const keyInfo = {
      id: "k-gen-1",
      name: "inkshine-android",
      keyType: "ed25519",
      encrypted: true,
      fingerprint: "SHA256:abc",
      createdAt: 1234,
      unlocked: true,
      biometricEnabled: true,
      publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest inkshine-android",
    };

    const genFullPromise = bridge.connection?.generateSshKey?.({
      name: "inkshine-android",
      enableBiometric: true,
      passphrase: "pw",
    });
    expect(calls[0]?.method).toBe("connection.generateSshKey");
    expect(calls[0]?.params).toEqual({
      name: "inkshine-android",
      enableBiometric: true,
      passphrase: "pw",
    });
    reply(calls[0]?.requestId ?? "", true, { ok: true, value: keyInfo });
    expect(await genFullPromise).toEqual({ ok: true, value: keyInfo });

    const genMinimalPromise = bridge.connection?.generateSshKey?.({ name: "plain-key" });
    expect(calls[1]?.method).toBe("connection.generateSshKey");
    expect(calls[1]?.params).toEqual({ name: "plain-key" });
    reply(calls[1]?.requestId ?? "", true, {
      ok: true,
      value: { ...keyInfo, id: "k-gen-2", name: "plain-key", biometricEnabled: false },
    });
    expect((await genMinimalPromise)?.ok).toBe(true);

    const enableWithPassPromise = bridge.connection?.enableSshKeyBiometric?.({
      keyId: "k-gen-2",
      passphrase: "secret",
    });
    expect(calls[2]?.method).toBe("connection.enableSshKeyBiometric");
    expect(calls[2]?.params).toEqual({ keyId: "k-gen-2", passphrase: "secret" });
    reply(calls[2]?.requestId ?? "", true, { ok: true, value: { ...keyInfo, id: "k-gen-2" } });
    expect((await enableWithPassPromise)?.ok).toBe(true);

    const enableNoPassPromise = bridge.connection?.enableSshKeyBiometric?.({ keyId: "k-gen-2" });
    expect(calls[3]?.method).toBe("connection.enableSshKeyBiometric");
    expect(calls[3]?.params).toEqual({ keyId: "k-gen-2" });
    reply(calls[3]?.requestId ?? "", true, { ok: true, value: { ...keyInfo, id: "k-gen-2" } });
    expect((await enableNoPassPromise)?.ok).toBe(true);

    const disablePromise = bridge.connection?.disableSshKeyBiometric?.("k-gen-2");
    expect(calls[4]?.method).toBe("connection.disableSshKeyBiometric");
    expect(calls[4]?.params).toEqual({ keyId: "k-gen-2" });
    reply(calls[4]?.requestId ?? "", true, {
      ok: true,
      value: { ...keyInfo, id: "k-gen-2", biometricEnabled: false },
    });
    expect((await disablePromise)?.ok).toBe(true);
  });

  it("dispatches connection.reconnectSsh with and without arguments", async () => {
    const { bridge, calls, reply } = setupBridge();
    const result = {
      state: { mode: "ssh", status: "connected", sshTarget: "alice@dev" },
      connected: true,
    };

    const emptyPromise = bridge.connection?.reconnectSsh?.();
    expect(calls[0]?.method).toBe("connection.reconnectSsh");
    expect(calls[0]?.params).toEqual({ request: {} });
    reply(calls[0]?.requestId ?? "", true, { ok: true, value: result });
    expect(await emptyPromise).toEqual({ ok: true, value: result });

    const withCredsPromise = bridge.connection?.reconnectSsh?.({
      passphrase: "secret",
      trustFingerprint: "SHA256:xyz",
    });
    expect(calls[1]?.method).toBe("connection.reconnectSsh");
    expect(calls[1]?.params).toEqual({
      request: { passphrase: "secret", trustFingerprint: "SHA256:xyz" },
    });
    reply(calls[1]?.requestId ?? "", true, { ok: true, value: result });
    expect(await withCredsPromise).toEqual({ ok: true, value: result });
  });
});
