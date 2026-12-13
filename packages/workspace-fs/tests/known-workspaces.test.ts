import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { sortKnownWorkspaces } from "@inkshine/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CentralSettingsStore } from "../src/index.ts";

let tmpRoot = "";
let store: CentralSettingsStore;
const knownFile = () => path.join(tmpRoot, "data", "known-workspaces.json");

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-known-test-"));
  store = new CentralSettingsStore({
    config: path.join(tmpRoot, "config"),
    data: path.join(tmpRoot, "data"),
    cache: path.join(tmpRoot, "cache"),
  });
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe("known workspaces store", () => {
  it("treats a missing file as an empty list", async () => {
    expect(await store.loadKnownWorkspaces()).toEqual({ ok: true, value: [] });
  });

  it("adds, updates and dedupes by resolved absolute path", async () => {
    await store.rememberWorkspace("/repo/a", 1);
    await store.rememberWorkspace("/repo/b", 2);
    await store.rememberWorkspace("/repo/x/../a/", 3);
    const res = await store.loadKnownWorkspaces();
    expect(res.ok && res.value).toEqual([
      { path: path.resolve("/repo/a"), lastOpenedAt: 3 },
      { path: path.resolve("/repo/b"), lastOpenedAt: 2 },
    ]);
  });

  it("keeps every entry when touched concurrently", async () => {
    await Promise.all(["/r/1", "/r/2", "/r/3"].map((p, i) => store.rememberWorkspace(p, i)));
    const res = await store.loadKnownWorkspaces();
    expect(res.ok && res.value.map((w) => w.path).sort()).toEqual(
      ["/r/1", "/r/2", "/r/3"].map((p) => path.resolve(p)).sort(),
    );
  });

  it("forget removes only that entry and leaves hot-exit buffers alone", async () => {
    await store.rememberWorkspace("/repo/a", 1);
    await store.rememberWorkspace("/repo/b", 2);
    await store.saveWindowSession({
      windowKey: "ws-a",
      workspaceRoot: "/repo/a",
      activeFilePath: "/repo/a/x.md",
      tabs: [
        {
          filePath: "/repo/a/x.md",
          dirtyContent: "unsaved",
          baseHash: null,
          mode: "raw",
          cursorOffset: 0,
        },
      ],
    });
    await store.forgetWorkspace("/repo/a");
    const res = await store.loadKnownWorkspaces();
    expect(res.ok && res.value).toEqual([{ path: path.resolve("/repo/b"), lastOpenedAt: 2 }]);
    const session = await store.loadWindowSession("ws-a");
    expect(session.ok && session.value?.tabs[0]?.dirtyContent).toBe("unsaved");
  });

  it("treats corrupt or invalid files as empty without throwing", async () => {
    await fs.mkdir(path.dirname(knownFile()), { recursive: true });
    for (const bad of ["{not json", '{"schemaVersion":1,"workspaces":[{"path":5}]}', "null"]) {
      await fs.writeFile(knownFile(), bad);
      expect(await store.loadKnownWorkspaces()).toEqual({ ok: true, value: [] });
    }
    // And can be overwritten with a valid list again
    await store.rememberWorkspace("/repo/a", 1);
    const res = await store.loadKnownWorkspaces();
    expect(res.ok && res.value).toEqual([{ path: path.resolve("/repo/a"), lastOpenedAt: 1 }]);
  });

  it("sorts by last visited or by folder name", () => {
    const list = [
      { path: "/x/zeta", lastOpenedAt: 3 },
      { path: "/y/alpha", lastOpenedAt: 1 },
      { path: "/z/Mid", lastOpenedAt: 2 },
    ];
    expect(sortKnownWorkspaces(list, "recent").map((w) => w.path)).toEqual([
      "/x/zeta",
      "/z/Mid",
      "/y/alpha",
    ]);
    expect(sortKnownWorkspaces(list, "name").map((w) => w.path)).toEqual([
      "/y/alpha",
      "/z/Mid",
      "/x/zeta",
    ]);
  });
});

describe("hot-exit closed flag", () => {
  const session = (windowKey: string, dirtyContent: string | null = null) => ({
    windowKey,
    workspaceRoot: `/repo/${windowKey}`,
    activeFilePath: null,
    tabs: [
      { filePath: "/x.md", dirtyContent, baseHash: null, mode: "raw" as const, cursorOffset: 0 },
    ],
  });
  const windows = async () => {
    const res = await store.loadHotExitState();
    return res.ok ? res.value.windows : [];
  };

  it("marks closed but keeps unsaved buffers, and saving again reopens", async () => {
    await store.saveWindowSession(session("a", "unsaved"));
    await store.markWindowClosed("a");
    expect(await windows()).toEqual([{ ...session("a", "unsaved"), closed: true }]);
    await store.saveWindowSession(session("a", "unsaved"));
    expect((await windows())[0]?.closed).toBeUndefined();
  });

  it("does not drop entries when writes overlap", async () => {
    await Promise.all([
      store.saveWindowSession(session("a")),
      store.saveWindowSession(session("b")),
      store.markWindowClosed("a"),
    ]);
    expect((await windows()).map((w) => [w.windowKey, w.closed ?? false])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });
});
