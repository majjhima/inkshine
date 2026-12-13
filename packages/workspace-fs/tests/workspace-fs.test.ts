import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ContentHash } from "@inkshine/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CentralSettingsStore,
  WorkspaceWatcher,
  confinePath,
  createFileExclusive,
  listWorkspaceTree,
  movePathToCentralTrash,
  parseOmarchyColorsToml,
  readFileSnapshot,
  renameConfinedPath,
  searchInWorkspace,
  statWorkspaceFile,
  writeFileAtomic,
} from "../src/index.ts";

let tmpRoot = "";

beforeEach(async () => {
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-ws-test-")));
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe("@inkshine/workspace-fs", () => {
  it("blocks path traversal and symlink escapes outside workspace root", async () => {
    const inside = path.join(tmpRoot, "workspace");
    const outside = path.join(tmpRoot, "secret.txt");
    await fs.mkdir(inside, { recursive: true });
    await fs.writeFile(outside, "top-secret", "utf8");

    const traversal = await confinePath(inside, "../secret.txt");
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.error._tag).toBe("PathEscapeError");

    const linkPath = path.join(inside, "escape-link.txt");
    try {
      await fs.symlink(outside, linkPath);
      const symlinkRes = await confinePath(inside, linkPath);
      expect(symlinkRes.ok).toBe(false);
      if (!symlinkRes.ok) expect(symlinkRes.error._tag).toBe("PathEscapeError");
    } catch (err) {
      if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
        throw err;
      }
      const outsideDir = path.join(tmpRoot, "secret-dir");
      await fs.mkdir(outsideDir, { recursive: true });
      await fs.writeFile(path.join(outsideDir, "secret.txt"), "top-secret", "utf8");
      const dirLink = path.join(inside, "escape-dir-link");
      await fs.symlink(outsideDir, dirLink, "junction");
      const junctionRes = await confinePath(inside, path.join(dirLink, "secret.txt"));
      expect(junctionRes.ok).toBe(false);
      if (!junctionRes.ok) expect(junctionRes.error._tag).toBe("PathEscapeError");
    }
  });

  it("writes atomically, detects stale base hash conflicts, and trashes safely", async () => {
    const file = path.join(tmpRoot, "doc.md");
    const created = await createFileExclusive(file, "hello\n", tmpRoot);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Duplicate create fails
    const dup = await createFileExclusive(file, "again", tmpRoot);
    expect(dup.ok).toBe(false);

    // Stale hash fails with ConflictError + diskContent
    const stale = await writeFileAtomic(file, "mine\n", "wronghash" as ContentHash, {
      rootDir: tmpRoot,
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.error._tag).toBe("ConflictError");
      if (stale.error._tag === "ConflictError") {
        expect(stale.error.diskContent).toBe("hello\n");
      }
    }

    // Valid hash succeeds
    const updated = await writeFileAtomic(file, "updated\n", created.value.hash, {
      rootDir: tmpRoot,
    });
    expect(updated.ok).toBe(true);

    const readBack = await readFileSnapshot(file, tmpRoot);
    expect(readBack.ok && readBack.value.content).toBe("updated\n");

    // Trash moves file out of workspace without deleting data
    const trashDir = path.join(tmpRoot, "_trash");
    const trashed = await movePathToCentralTrash(file, trashDir, tmpRoot);
    expect(trashed.ok).toBe(true);
    const trashFiles = await fs.readdir(trashDir);
    expect(trashFiles).toHaveLength(1);
  });

  it("lists tree, searches in folder, and persists central settings + hot-exit", async () => {
    await fs.writeFile(path.join(tmpRoot, "plan.md"), "# Plan\nSearchTarget alpha\n", "utf8");
    const tree = await listWorkspaceTree(tmpRoot);
    expect(tree.ok && tree.value.some((n) => n.name === "plan.md")).toBe(true);

    const matches = await searchInWorkspace(tmpRoot, "searchtarget");
    expect(matches.ok && matches.value).toHaveLength(1);
    if (matches.ok) {
      expect(matches.value[0]?.line).toBe(2);
    }

    const store = new CentralSettingsStore({
      config: path.join(tmpRoot, "cfg"),
      data: path.join(tmpRoot, "data"),
      cache: path.join(tmpRoot, "cache"),
    });
    const defaults = await store.loadSettings();
    expect(defaults.ok && defaults.value.defaultMode).toBe("wysiwyg");

    if (defaults.ok) {
      const saved = await store.saveSettings({ ...defaults.value, vimEnabled: true });
      expect(saved.ok && saved.value.vimEnabled).toBe(true);
    }

    const saveWin = await store.saveWindowSession({
      windowKey: "win-1",
      workspaceRoot: tmpRoot,
      activeFilePath: path.join(tmpRoot, "plan.md"),
      tabs: [
        {
          filePath: path.join(tmpRoot, "plan.md"),
          dirtyContent: "unsaved draft",
          baseHash: "abc12345",
          mode: "wysiwyg",
          cursorOffset: 5,
        },
      ],
    });
    expect(saveWin.ok).toBe(true);
    const restored = await store.loadWindowSession("win-1");
    expect(restored.ok && restored.value?.tabs[0]?.dirtyContent).toBe("unsaved draft");
  });

  it("parses Omarchy colors.toml cleanly", () => {
    const palette = parseOmarchyColorsToml(`
mode = "dark"
background = "#282828"
dark_background = "#1e1e1e"
lighter_background = "#3c3836"
foreground = "#d4be98"
accent = "#7daea3"
red = "#ea6962"
`);
    expect(palette?.name).toBe("Omarchy");
    expect(palette?.background).toBe("#282828");
    expect(palette?.accent).toBe("#7daea3");
  });

  it("skips unreadable subdirectories and ignored dirs without aborting tree walk", async () => {
    await fs.writeFile(path.join(tmpRoot, "keep.md"), "# Keep\n", "utf8");
    await fs.mkdir(path.join(tmpRoot, ".venv"), { recursive: true });
    await fs.writeFile(path.join(tmpRoot, ".venv", "ignore.py"), "x = 1\n", "utf8");
    const locked = path.join(tmpRoot, "locked");
    await fs.mkdir(locked, { recursive: true });
    await fs.writeFile(path.join(locked, "hidden.txt"), "secret\n", "utf8");
    const checkLocked = process.platform !== "win32" && process.getuid?.() !== 0;
    if (checkLocked) {
      await fs.chmod(locked, 0o000);
    }
    try {
      const res = await listWorkspaceTree(tmpRoot);
      expect(res.ok).toBe(true);
      if (res.ok) {
        const names = res.value.map((n) => n.name);
        expect(names).toContain("keep.md");
        expect(names).not.toContain(".venv");
        if (checkLocked) {
          const lockedNode = res.value.find((n) => n.name === "locked");
          expect(lockedNode?.children).toEqual([]);
        }
      }
    } finally {
      if (checkLocked) {
        await fs.chmod(locked, 0o755);
      }
    }
  });

  it("watcher emits created for newly created+written files and watches new subdirectories", async () => {
    const watcher = new WorkspaceWatcher();
    const events: Array<{ kind: string; filePath: string }> = [];
    watcher.onEvent((ev) => events.push(ev));
    watcher.watchRoot(tmpRoot);

    const waitFor = async (pred: () => boolean) => {
      for (let i = 0; i < 60; i += 1) {
        if (pred()) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      return false;
    };

    try {
      const newFile = path.join(tmpRoot, "fresh.md");
      await fs.writeFile(newFile, "hello world\n", "utf8");
      const sawCreated = await waitFor(() =>
        events.some((e) => e.filePath === newFile && e.kind === "created"),
      );
      expect(sawCreated).toBe(true);

      const subDir = path.join(tmpRoot, "nested");
      await fs.mkdir(subDir);
      await waitFor(() => events.some((e) => e.filePath === subDir));
      const nestedFile = path.join(subDir, "inside.md");
      await fs.writeFile(nestedFile, "nested content\n", "utf8");
      const sawNested = await waitFor(() =>
        events.some((e) => e.filePath === nestedFile && e.kind === "created"),
      );
      expect(sawNested).toBe(true);
    } finally {
      watcher.close();
    }
  });

  it("classifies atomic rename-over-target as changed, atomic new file as created, and handles delete+recreate", async () => {
    const existing = path.join(tmpRoot, "doc.md");
    await fs.writeFile(existing, "initial root\n", "utf8");
    const subDir = path.join(tmpRoot, "sub");
    await fs.mkdir(subDir);
    const nested = path.join(subDir, "note.md");
    await fs.writeFile(nested, "initial nested\n", "utf8");

    const watcher = new WorkspaceWatcher();
    const events: Array<{ kind: string; filePath: string }> = [];
    watcher.onEvent((ev) => events.push(ev));
    watcher.watchRoot(tmpRoot);

    const waitFor = async (pred: () => boolean) => {
      for (let i = 0; i < 60; i += 1) {
        if (pred()) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      return false;
    };

    try {
      // Let attachSubdirsAsync attach `sub` and seed its entries
      await new Promise((r) => setTimeout(r, 60));

      // Atomic rename over existing root file -> changed (not created)
      const tmpRootFile = path.join(tmpRoot, ".doc.md.tmp-swap");
      await fs.writeFile(tmpRootFile, "updated root via rename\n", "utf8");
      await fs.rename(tmpRootFile, existing);
      const rootChanged = await waitFor(() =>
        events.some((e) => e.filePath === existing && e.kind === "changed"),
      );
      expect(rootChanged).toBe(true);
      expect(events.some((e) => e.filePath === existing && e.kind === "created")).toBe(false);

      // Atomic rename over existing nested file -> changed (not created)
      const tmpNestedFile = path.join(subDir, ".note.md.tmp-swap");
      await fs.writeFile(tmpNestedFile, "updated nested via rename\n", "utf8");
      await fs.rename(tmpNestedFile, nested);
      const nestedChanged = await waitFor(() =>
        events.some((e) => e.filePath === nested && e.kind === "changed"),
      );
      expect(nestedChanged).toBe(true);
      expect(events.some((e) => e.filePath === nested && e.kind === "created")).toBe(false);

      // Atomic rename to brand-new target -> created
      const brandNew = path.join(tmpRoot, "atomic-new.md");
      const tmpNew = path.join(tmpRoot, ".atomic-new.tmp-swap");
      await fs.writeFile(tmpNew, "brand new atomic\n", "utf8");
      await fs.rename(tmpNew, brandNew);
      const sawAtomicCreated = await waitFor(() =>
        events.some((e) => e.filePath === brandNew && e.kind === "created"),
      );
      expect(sawAtomicCreated).toBe(true);

      // In-place edit -> changed; delete -> deleted; recreate -> created
      events.length = 0;
      await fs.writeFile(existing, "in-place edit\n", "utf8");
      expect(
        await waitFor(() => events.some((e) => e.filePath === existing && e.kind === "changed")),
      ).toBe(true);

      events.length = 0;
      await fs.rm(existing);
      expect(
        await waitFor(() => events.some((e) => e.filePath === existing && e.kind === "deleted")),
      ).toBe(true);

      events.length = 0;
      await fs.writeFile(existing, "recreated\n", "utf8");
      expect(
        await waitFor(() => events.some((e) => e.filePath === existing && e.kind === "created")),
      ).toBe(true);
    } finally {
      watcher.close();
    }
  });

  it("canonicalizes symlinked workspace roots and suppresses own writes via markOwnWrite", async () => {
    const realWs = path.join(tmpRoot, "real-ws");
    const wsLink = path.join(tmpRoot, "ws-link");
    await fs.mkdir(realWs, { recursive: true });
    const realNote = path.join(realWs, "note.md");
    const realOwn = path.join(realWs, "own.md");
    await fs.writeFile(realNote, "original note\n", "utf8");
    await fs.writeFile(realOwn, "initial own\n", "utf8");
    await fs.symlink(realWs, wsLink, process.platform === "win32" ? "junction" : undefined);

    const treeRes = await listWorkspaceTree(wsLink);
    expect(treeRes.ok).toBe(true);
    if (treeRes.ok) {
      expect(treeRes.value.some((n) => n.path === realNote)).toBe(true);
    }
    const snapRes = await readFileSnapshot(path.join(wsLink, "note.md"), wsLink);
    expect(snapRes.ok && snapRes.value.filePath).toBe(realNote);

    const watcher = new WorkspaceWatcher();
    const events: Array<{ kind: string; filePath: string }> = [];
    watcher.onEvent((ev) => events.push(ev));
    watcher.watchRoot(wsLink);

    const waitFor = async (pred: () => boolean) => {
      for (let i = 0; i < 60; i += 1) {
        if (pred()) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      return false;
    };

    try {
      // Own write using symlinked path should be suppressed even though watcher watches canonical realWs
      const ownRes = await writeFileAtomic(path.join(wsLink, "own.md"), "saved by app\n", null, {
        rootDir: wsLink,
        onOwnWrite: (abs) => watcher.markOwnWrite(abs),
      });
      expect(ownRes.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 180));
      expect(events.some((e) => e.filePath === realOwn)).toBe(false);

      // External atomic write on realNote emits canonical realNote path with kind "changed"
      const tmpSwap = path.join(realWs, ".note.md.tmp-swap");
      await fs.writeFile(tmpSwap, "external symlink edit\n", "utf8");
      await fs.rename(tmpSwap, realNote);
      const sawCanonicalChange = await waitFor(() =>
        events.some((e) => e.filePath === realNote && e.kind === "changed"),
      );
      expect(sawCanonicalChange).toBe(true);
    } finally {
      watcher.close();
    }
  });

  it("stats confined files and rejects missing paths, directories, and escapes", async () => {
    const insideDir = path.join(tmpRoot, "inside");
    const subDir = path.join(insideDir, "sub");
    const note = path.join(insideDir, "pic.png");
    const outside = path.join(tmpRoot, "outside.png");
    await fs.mkdir(subDir, { recursive: true });
    await fs.writeFile(note, "pngdata", "utf8");
    await fs.writeFile(outside, "nope", "utf8");

    const okRes = await statWorkspaceFile(note, insideDir);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.value.filePath).toBe(note);
      expect(okRes.value.size).toBe(7);
      expect(typeof okRes.value.mtimeMs).toBe("number");
      expect(typeof okRes.value.ino).toBe("number");
    }

    const missingRes = await statWorkspaceFile(path.join(insideDir, "missing.png"), insideDir);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.error._tag).toBe("NotFoundError");

    const dirRes = await statWorkspaceFile(subDir, insideDir);
    expect(dirRes.ok).toBe(false);
    if (!dirRes.ok) expect(dirRes.error._tag).toBe("NotFoundError");

    const escapeRes = await statWorkspaceFile(outside, insideDir);
    expect(escapeRes.ok).toBe(false);
    if (!escapeRes.ok) expect(escapeRes.error._tag).toBe("PathEscapeError");
  });

  it("allows ..-prefixed filenames, rejects disallowRoot operations, preserves file modes, prevents clobber renames, and validates sessions", async () => {
    const wsDir = path.join(tmpRoot, "ws-sec");
    await fs.mkdir(wsDir, { recursive: true });

    // Valid ..notes.md filename inside workspace is allowed
    const dotdot = path.join(wsDir, "..notes.md");
    const confined = await confinePath(wsDir, dotdot);
    expect(confined.ok).toBe(true);

    // disallowRoot blocks trashing or renaming the workspace root itself
    const trashRoot = await movePathToCentralTrash(wsDir, path.join(tmpRoot, "trash"), wsDir);
    expect(trashRoot.ok).toBe(false);
    if (!trashRoot.ok) expect(trashRoot.error._tag).toBe("PathEscapeError");

    const renameRoot = await renameConfinedPath(wsDir, path.join(wsDir, "moved"), wsDir);
    expect(renameRoot.ok).toBe(false);
    if (!renameRoot.ok) expect(renameRoot.error._tag).toBe("PathEscapeError");

    // writeFileAtomic preserves 0755 and 0600 modes across atomic replacement
    const scriptFile = path.join(wsDir, "run.sh");
    await fs.writeFile(scriptFile, "#!/bin/sh\necho 1\n", { encoding: "utf8", mode: 0o755 });
    await fs.chmod(scriptFile, 0o755);
    const wrExec = await writeFileAtomic(scriptFile, "#!/bin/sh\necho 2\n", null, {
      rootDir: wsDir,
    });
    expect(wrExec.ok).toBe(true);
    if (process.platform !== "win32") {
      expect((await fs.stat(scriptFile)).mode & 0o777).toBe(0o755);
    }

    const secretFile = path.join(wsDir, ".env.secret");
    await fs.writeFile(secretFile, "KEY=1\n", { encoding: "utf8", mode: 0o600 });
    await fs.chmod(secretFile, 0o600);
    const wrSecret = await writeFileAtomic(secretFile, "KEY=2\n", null, { rootDir: wsDir });
    expect(wrSecret.ok).toBe(true);
    if (process.platform !== "win32") {
      expect((await fs.stat(secretFile)).mode & 0o777).toBe(0o600);
    }

    // renameConfinedPath rejects overwriting an existing destination
    const aPath = path.join(wsDir, "a.md");
    const bPath = path.join(wsDir, "b.md");
    await fs.writeFile(aPath, "A", "utf8");
    await fs.writeFile(bPath, "B", "utf8");
    const clobber = await renameConfinedPath(aPath, bPath, wsDir);
    expect(clobber.ok).toBe(false);
    if (!clobber.ok) expect(clobber.error._tag).toBe("ConflictError");
    expect(await fs.readFile(bPath, "utf8")).toBe("B");

    // CentralSettingsStore rejects malformed hot-exit sessions and sets 0600 mode
    const store = new CentralSettingsStore({
      config: path.join(tmpRoot, "cfg"),
      data: path.join(tmpRoot, "data"),
      cache: path.join(tmpRoot, "cache"),
    });
    const badSave = await store.saveWindowSession({ windowKey: "w1", tabs: "bad" } as never);
    expect(badSave.ok).toBe(false);
    if (!badSave.ok) expect(badSave.error._tag).toBe("ValidationError");

    const goodSave = await store.saveWindowSession({
      windowKey: "w1",
      workspaceRoot: wsDir,
      activeFilePath: aPath,
      tabs: [],
    });
    expect(goodSave.ok).toBe(true);
    if (process.platform !== "win32") {
      expect((await fs.stat(path.join(tmpRoot, "data", "hot-exit.json"))).mode & 0o777).toBe(0o600);
    }
  });

  it("serializes concurrent CentralSettingsStore.saveSettings writes in call order", async () => {
    const store = new CentralSettingsStore({
      config: path.join(tmpRoot, "cfg"),
      data: path.join(tmpRoot, "data"),
      cache: path.join(tmpRoot, "cache"),
    });
    const defaultsRes = await store.loadSettings();
    expect(defaultsRes.ok).toBe(true);
    if (!defaultsRes.ok) return;
    const base = defaultsRes.value;

    const results = await Promise.all([
      store.saveSettings({ ...base, vimEnabled: true }),
      store.saveSettings({ ...base, vimEnabled: true, sidebarVisible: false }),
      store.saveSettings({ ...base, vimEnabled: true, sidebarVisible: true }),
      store.saveSettings({ ...base, vimEnabled: false, sidebarVisible: true }),
    ]);

    expect(results.every((r) => r.ok)).toBe(true);
    const reloaded = await store.loadSettings();
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      expect(reloaded.value.vimEnabled).toBe(false);
      expect(reloaded.value.sidebarVisible).toBe(true);
    }
  });
});
