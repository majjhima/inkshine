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
});
