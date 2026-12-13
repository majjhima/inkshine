import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type HostServerInfo,
  type HostServerInstance,
  REMOTE_HOST_DISABLED_EXIT_CODE,
  REMOTE_HOST_DISABLED_MARKER,
  createInkshineHostServer,
  parseHostCliArgs,
  runHostServerCli,
} from "../src/index.ts";

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]) {
  await execFileAsync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Inkshine Test",
      GIT_AUTHOR_EMAIL: "test@inkshine.local",
      GIT_COMMITTER_NAME: "Inkshine Test",
      GIT_COMMITTER_EMAIL: "test@inkshine.local",
    },
  });
}

async function rpc<T = unknown>(
  info: HostServerInfo,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(`${info.url}/api/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${info.token}`,
    },
    body: JSON.stringify({ method, params }),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as { result: T };
  return json.result;
}

describe("@inkshine/host-server", () => {
  let tmpBase = "";
  let wsDir = "";
  let outsideFile = "";
  let server: HostServerInstance | null = null;
  let info: HostServerInfo;

  beforeEach(async () => {
    tmpBase = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-host-test-")));
    wsDir = path.join(tmpBase, "workspace");
    await fs.mkdir(path.join(wsDir, "notes"), { recursive: true });
    await fs.writeFile(
      path.join(wsDir, "README.md"),
      "# Hello\r\nWorld\r\n[[notes/sub]]\r\n",
      "utf8",
    );
    await fs.writeFile(path.join(wsDir, "notes", "sub.md"), "# Sub Note\nBacklink test\n", "utf8");
    // Tiny valid 1x1 PNG
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await fs.writeFile(path.join(wsDir, "pixel.png"), Buffer.from(pngBase64, "base64"));

    outsideFile = path.join(tmpBase, "secret.txt");
    await fs.writeFile(outsideFile, "top secret", "utf8");

    server = createInkshineHostServer({
      host: "127.0.0.1",
      port: 0,
      dirs: {
        config: path.join(tmpBase, "xdg-config"),
        data: path.join(tmpBase, "xdg-data"),
        cache: path.join(tmpBase, "xdg-cache"),
      },
    });
    info = await server.start();
  });

  afterEach(async () => {
    await server?.stop();
    server = null;
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it("exposes health check without auth and rejects unauthorized or untrusted-origin calls", async () => {
    const health = await fetch(`${info.url}/api/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { ok: boolean };
    expect(healthJson.ok).toBe(true);

    const noAuth = await fetch(`${info.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "context.getInitial", params: {} }),
    });
    expect(noAuth.status).toBe(401);

    const badOrigin = await fetch(`${info.url}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${info.token}`,
        origin: "https://evil.example",
      },
      body: JSON.stringify({ method: "context.getInitial", params: {} }),
    });
    expect(badOrigin.status).toBe(403);

    const androidOrigin = await fetch(`${info.url}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${info.token}`,
        origin: "https://appassets.androidplatform.net",
      },
      body: JSON.stringify({ method: "context.getInitial", params: {} }),
    });
    expect(androidOrigin.status).toBe(200);
  });

  it("supports workspace operations, CRLF writes, conflict detection, search, backlinks, and path confinement", async () => {
    const opened = await rpc<{ ok: boolean; value: { windowKey: string; workspaceRoot: string } }>(
      info,
      "workspaces.open",
      { folderPath: wsDir },
    );
    expect(opened.ok).toBe(true);
    expect(opened.value.workspaceRoot).toBe(wsDir);

    const tree = await rpc<{ ok: boolean; value: Array<{ name: string }> }>(
      info,
      "workspace.listTree",
      { rootPath: wsDir },
    );
    expect(tree.ok).toBe(true);
    expect(tree.value.map((n) => n.name)).toContain("README.md");

    const readmePath = path.join(wsDir, "README.md");
    const snap = await rpc<{ ok: boolean; value: { content: string; hash: string } }>(
      info,
      "workspace.readFile",
      { filePath: readmePath },
    );
    expect(snap.ok).toBe(true);
    expect(snap.value.content).toBe("# Hello\r\nWorld\r\n[[notes/sub]]\r\n");

    const statRes = await rpc<{ ok: boolean; value: { size: number } }>(
      info,
      "workspace.statFile",
      { filePath: readmePath },
    );
    expect(statRes.ok).toBe(true);
    expect(statRes.value.size).toBeGreaterThan(0);

    // Write with matching hash preserves CRLF
    const updatedText = "# Hello\r\nUpdated\r\n[[notes/sub]]\r\n";
    const writeOk = await rpc<{ ok: boolean; value: { hash: string } }>(
      info,
      "workspace.writeFile",
      {
        filePath: readmePath,
        content: updatedText,
        expectedHash: snap.value.hash,
      },
    );
    expect(writeOk.ok).toBe(true);
    expect(await fs.readFile(readmePath, "utf8")).toBe(updatedText);

    // Stale hash triggers ConflictError
    const conflict = await rpc<{ ok: boolean; error: { _tag: string } }>(
      info,
      "workspace.writeFile",
      {
        filePath: readmePath,
        content: "overwrite",
        expectedHash: snap.value.hash,
      },
    );
    expect(conflict.ok).toBe(false);
    expect(conflict.error._tag).toBe("ConflictError");

    // Path escape is rejected
    const escaped = await rpc<{ ok: boolean; error: { _tag: string } }>(
      info,
      "workspace.readFile",
      { filePath: outsideFile },
    );
    expect(escaped.ok).toBe(false);
    expect(escaped.error._tag).toBe("PathEscapeError");

    // Create, rename, trash
    const createdPath = path.join(wsDir, "draft.md");
    const createRes = await rpc<{ ok: boolean }>(info, "workspace.createFile", {
      filePath: createdPath,
      initialContent: "draft body\n",
    });
    expect(createRes.ok).toBe(true);

    const renamedPath = path.join(wsDir, "renamed.md");
    const renameRes = await rpc<{ ok: boolean }>(info, "workspace.renamePath", {
      oldPath: createdPath,
      newPath: renamedPath,
    });
    expect(renameRes.ok).toBe(true);

    const trashRes = await rpc<{ ok: boolean }>(info, "workspace.trashPath", {
      targetPath: renamedPath,
    });
    expect(trashRes.ok).toBe(true);

    // Search and backlinks
    const searchRes = await rpc<{ ok: boolean; value: Array<{ relativePath: string }> }>(
      info,
      "workspace.search",
      { rootPath: wsDir, query: "Updated" },
    );
    expect(searchRes.ok).toBe(true);
    expect(searchRes.value.some((m) => m.relativePath === "README.md")).toBe(true);

    const backlinksRes = await rpc<{ ok: boolean; value: Array<{ filePath: string }> }>(
      info,
      "workspace.listBacklinks",
      { rootPath: wsDir, filePath: path.join(wsDir, "notes", "sub.md") },
    );
    expect(backlinksRes.ok).toBe(true);
    expect(backlinksRes.value.some((b) => b.filePath === readmePath)).toBe(true);

    // Subdirectory browser
    const subdirsRes = await rpc<{
      ok: boolean;
      value: { currentPath: string; entries: Array<{ name: string; path: string }> };
    }>(info, "workspace.listSubdirectories", { dirPath: wsDir });
    expect(subdirsRes.ok).toBe(true);
    expect(subdirsRes.value.entries.map((e) => e.name)).toContain("notes");
  });

  it("serves confined workspace assets and rejects path traversal", async () => {
    await rpc(info, "workspaces.open", { folderPath: wsDir });
    const doc = path.join(wsDir, "README.md");

    const okUrl = new URL(`${info.url}/api/asset`);
    okUrl.searchParams.set("doc", doc);
    okUrl.searchParams.set("asset", "pixel.png");
    const assetRes = await fetch(okUrl, {
      headers: { authorization: `Bearer ${info.token}` },
    });
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("image/png");

    const escapeUrl = new URL(`${info.url}/api/asset`);
    escapeUrl.searchParams.set("doc", doc);
    escapeUrl.searchParams.set("asset", "../secret.txt");
    const escapeRes = await fetch(escapeUrl, {
      headers: { authorization: `Bearer ${info.token}` },
    });
    expect(escapeRes.status).toBe(403);
  });

  it("streams external file watcher events via SSE", async () => {
    await rpc(info, "workspaces.open", { folderPath: wsDir });

    const abortController = new AbortController();
    const res = await fetch(`${info.url}/api/events`, {
      headers: { authorization: `Bearer ${info.token}` },
      signal: abortController.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) return;

    const decoder = new TextDecoder();
    let buffer = "";
    const waitForEvent = async (needle: string): Promise<string> => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return buffer;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const next = await Promise.race([
          reader.read(),
          new Promise<{ value?: undefined; done: true }>((resolve) => {
            timer = setTimeout(() => resolve({ done: true }), remaining);
          }),
        ]).finally(() => {
          if (timer !== undefined) clearTimeout(timer);
        });
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
      }
      return buffer;
    };

    const readyText = await waitForEvent("event: ready");
    expect(readyText).toContain("event: ready");

    // External modification on disk should arrive over SSE
    await fs.writeFile(path.join(wsDir, "README.md"), "# External Edit\n", "utf8");
    const changeText = await waitForEvent("README.md");
    expect(changeText).toContain("event: external-file");
    expect(changeText).toContain("README.md");

    abortController.abort();
  });

  it("provides git diff stats/pairs and central review store CRUD", async () => {
    await git(wsDir, "init");
    await git(wsDir, "add", ".");
    await git(wsDir, "commit", "-m", "initial");
    await fs.writeFile(path.join(wsDir, "README.md"), "# Modified\r\n", "utf8");

    await rpc(info, "workspaces.open", { folderPath: wsDir });
    expect(await rpc<boolean>(info, "git.isRepo", { rootPath: wsDir })).toBe(true);

    const stats = await rpc<{ ok: boolean; value: Array<{ filePath: string; status: string }> }>(
      info,
      "git.workingTreeStats",
      { rootPath: wsDir },
    );
    expect(stats.ok).toBe(true);
    expect(stats.value.some((s) => s.filePath === "README.md" && s.status === "M")).toBe(true);

    const pair = await rpc<{ ok: boolean; value: { original: string; modified: string } }>(
      info,
      "git.fileDiffPair",
      { rootPath: wsDir, filePath: "README.md" },
    );
    expect(pair.ok).toBe(true);
    expect(pair.value.modified).toBe("# Modified\r\n");

    const added = await rpc<{ ok: boolean; value: { id: string } }>(info, "review.add", {
      projectRoot: wsDir,
      input: {
        filePath: "README.md",
        context: "file",
        startLine: 1,
        endLine: 1,
        excerpt: "# Modified",
        body: "Fix title",
      },
    });
    expect(added.ok).toBe(true);

    const exported = await rpc<{ ok: boolean; value: string }>(info, "review.exportPrompt", {
      projectRoot: wsDir,
    });
    expect(exported.ok).toBe(true);
    expect(exported.value).toContain("Fix title");
  });

  it("enforces opt-in gating and supports --token-stdin + --exit-on-stdin-eof", async () => {
    const dirs = {
      config: path.join(tmpBase, "cli-config"),
      data: path.join(tmpBase, "cli-data"),
      cache: path.join(tmpBase, "cli-cache"),
    };

    const parsed = parseHostCliArgs([
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--token-stdin",
      "--exit-on-stdin-eof",
      "--require-opt-in",
      "--no-sandbox",
      "--print-ready",
    ]);
    expect(parsed.tokenStdin).toBe(true);
    expect(parsed.exitOnStdinEof).toBe(true);
    expect(parsed.requireOptIn).toBe(true);
    expect(parsed.printReady).toBe(true);

    // 1. Disabled by default -> refuses with exit code 78
    let stderrBuf = "";
    const denied = await runHostServerCli(["--require-opt-in"], {
      dirs,
      registerSignals: false,
      stderr: {
        write(chunk: string | Uint8Array) {
          stderrBuf += chunk.toString();
          return true;
        },
      },
    });
    expect(denied.exitCode).toBe(REMOTE_HOST_DISABLED_EXIT_CODE);
    expect(stderrBuf).toContain(REMOTE_HOST_DISABLED_MARKER);

    // 2. --enable-remote --allow-root updates settings.json
    let stdoutBuf = "";
    const enabledRes = await runHostServerCli(["--enable-remote", "--allow-root", wsDir], {
      dirs,
      registerSignals: false,
      stdout: {
        write(chunk: string | Uint8Array) {
          stdoutBuf += chunk.toString();
          return true;
        },
      },
    });
    expect(enabledRes.exitCode).toBe(0);
    expect(stdoutBuf).toContain("enabled");
    const settingsJson = JSON.parse(
      await fs.readFile(path.join(dirs.config, "settings.json"), "utf8"),
    ) as { remoteHostEnabled?: boolean; remoteAllowedRoots?: string[] };
    expect(settingsJson.remoteHostEnabled).toBe(true);
    expect(settingsJson.remoteAllowedRoots).toEqual([await fs.realpath(wsDir)]);

    // 3. Opted-in -> --token-stdin + --exit-on-stdin-eof starts and stops cleanly
    const fakeStdin = new PassThrough();
    const secretToken = "deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    let readyStdout = "";

    const cliPromise = runHostServerCli(
      [
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--token-stdin",
        "--exit-on-stdin-eof",
        "--require-opt-in",
        "--workspace",
        wsDir,
        "--print-ready",
      ],
      {
        dirs,
        stdin: fakeStdin,
        registerSignals: false,
        stdout: {
          write(chunk: string | Uint8Array) {
            readyStdout += chunk.toString();
            return true;
          },
        },
      },
    );

    fakeStdin.write(`${secretToken}\n`);
    const running = await cliPromise;
    expect(running.exitCode).toBe(0);
    const ready = JSON.parse(readyStdout.trim()) as {
      url: string;
      port: number;
      pid: number;
      token?: string;
    };
    expect(ready.port).toBeGreaterThan(0);
    expect(ready.token).toBeUndefined();

    const wrongTokenRes = await fetch(`${ready.url}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer wrong",
      },
      body: JSON.stringify({ method: "workspace.getRoot", params: {} }),
    });
    expect(wrongTokenRes.status).toBe(401);

    const okRes = await fetch(`${ready.url}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secretToken}`,
      },
      body: JSON.stringify({ method: "workspace.getRoot", params: {} }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { result: string | null };
    expect(okBody.result).toBe(await fs.realpath(wsDir));

    // Closing stdin triggers --exit-on-stdin-eof shutdown
    fakeStdin.end();
    const finalExitCode = await running.finished;
    expect(finalExitCode).toBe(0);

    // 4. --disable-remote restores the opt-in lock
    await runHostServerCli(["--disable-remote"], {
      dirs,
      registerSignals: false,
      stdout: { write: () => true },
    });
    const deniedAgain = await runHostServerCli(["--require-opt-in"], {
      dirs,
      registerSignals: false,
      stderr: { write: () => true },
    });
    expect(deniedAgain.exitCode).toBe(REMOTE_HOST_DISABLED_EXIT_CODE);
  });

  it("enforces allowedRoots across browsing, workspaces.open, symlinks, reviews, and remote settings.save", async () => {
    const rootA = path.join(tmpBase, "allowed-a");
    const rootASub = path.join(rootA, "sub");
    const rootB = path.join(tmpBase, "allowed-b");
    const secretDir = path.join(tmpBase, "secret-dir");
    await fs.mkdir(rootASub, { recursive: true });
    await fs.mkdir(rootB, { recursive: true });
    await fs.mkdir(secretDir, { recursive: true });
    await fs.writeFile(path.join(rootASub, "note.md"), "# Allowed Sub\n", "utf8");
    await fs.writeFile(path.join(secretDir, "private.md"), "# Secret\n", "utf8");
    // Symlink inside rootA pointing outside allowedRoots
    await fs.symlink(
      secretDir,
      path.join(rootA, "escape-link"),
      process.platform === "win32" ? "junction" : undefined,
    );

    const dirs = {
      config: path.join(tmpBase, "roots-config"),
      data: path.join(tmpBase, "roots-data"),
      cache: path.join(tmpBase, "roots-cache"),
    };

    // Empty allowlist denies everything cleanly
    const emptyServer = createInkshineHostServer({
      host: "127.0.0.1",
      port: 0,
      dirs,
      allowedRoots: [],
      initialWorkspaceRoot: secretDir,
    });
    const emptyInfo = await emptyServer.start();
    try {
      expect(emptyServer.getWorkspaceRoot()).toBeNull();
      const virtualEmpty = await rpc<{
        ok: boolean;
        value: { currentPath: string; entries: Array<{ path: string }> };
      }>(emptyInfo, "workspace.listSubdirectories", {});
      expect(virtualEmpty.ok).toBe(true);
      expect(virtualEmpty.value.currentPath).toBe("");
      expect(virtualEmpty.value.entries).toEqual([]);

      const openBlocked = await rpc<{ ok: boolean; error: { _tag: string } }>(
        emptyInfo,
        "workspaces.open",
        { folderPath: secretDir },
      );
      expect(openBlocked.ok).toBe(false);
      expect(openBlocked.error._tag).toBe("PathEscapeError");

      const readBlocked = await rpc<{ ok: boolean; error: { _tag: string } }>(
        emptyInfo,
        "workspace.readFile",
        { filePath: path.join(secretDir, "private.md") },
      );
      expect(readBlocked.ok).toBe(false);
      expect(readBlocked.error._tag).toBe("PathEscapeError");
    } finally {
      await emptyServer.stop();
    }

    // Two configured roots confine browsing, workspaces, reviews, and protect policy settings
    const scopedServer = createInkshineHostServer({
      host: "127.0.0.1",
      port: 0,
      dirs,
      allowedRoots: [rootA, rootB],
      initialWorkspaceRoot: secretDir,
    });
    const scopedInfo = await scopedServer.start();
    try {
      expect(scopedServer.getWorkspaceRoot()).toBeNull();

      const rootsList = await rpc<{
        ok: boolean;
        value: { currentPath: string; parentPath: string | null; entries: Array<{ path: string }> };
      }>(scopedInfo, "workspace.listSubdirectories", {});
      expect(rootsList.ok).toBe(true);
      expect(rootsList.value.currentPath).toBe("");
      expect(rootsList.value.parentPath).toBeNull();
      expect(rootsList.value.entries.map((e) => e.path)).toEqual([
        await fs.realpath(rootA),
        await fs.realpath(rootB),
      ]);

      // Inside rootA, parentPath clamps to "" (virtual root) and symlink escape is hidden
      const browseRootA = await rpc<{
        ok: boolean;
        value: { currentPath: string; parentPath: string | null; entries: Array<{ name: string }> };
      }>(scopedInfo, "workspace.listSubdirectories", { dirPath: rootA });
      expect(browseRootA.ok).toBe(true);
      expect(browseRootA.value.parentPath).toBe("");
      expect(browseRootA.value.entries.map((e) => e.name)).toEqual(["sub"]);

      // Opening outside or symlink-escaped directories fails cleanly
      const escapeOpen = await rpc<{ ok: boolean; error: { _tag: string } }>(
        scopedInfo,
        "workspaces.open",
        { folderPath: path.join(rootA, "escape-link") },
      );
      expect(escapeOpen.ok).toBe(false);
      expect(escapeOpen.error._tag).toBe("PathEscapeError");

      const reviewBlocked = await rpc<{ ok: boolean; error: { _tag: string } }>(
        scopedInfo,
        "review.list",
        { projectRoot: secretDir },
      );
      expect(reviewBlocked.ok).toBe(false);
      expect(reviewBlocked.error._tag).toBe("PathEscapeError");

      // While workspaceRoot is null, relative workspace.renamePath cannot escape allowedRoots
      const relRename = await rpc<{ ok: boolean; error: { _tag: string } }>(
        scopedInfo,
        "workspace.renamePath",
        { oldPath: ".ssh/id_ed25519", newPath: path.join(rootASub, "stolen") },
      );
      expect(relRename.ok).toBe(false);
      expect(relRename.error._tag).toBe("PathEscapeError");

      const rootRenameBlocked = await rpc<{ ok: boolean; error: { _tag: string } }>(
        scopedInfo,
        "workspace.renamePath",
        { oldPath: rootA, newPath: path.join(rootB, "moved-root") },
      );
      expect(rootRenameBlocked.ok).toBe(false);
      expect(rootRenameBlocked.error._tag).toBe("PathEscapeError");

      // Opening valid subdirectory inside rootA succeeds
      const subOpen = await rpc<{ ok: boolean; value: { workspaceRoot: string } }>(
        scopedInfo,
        "workspaces.open",
        { folderPath: rootASub },
      );
      expect(subOpen.ok).toBe(true);
      expect(subOpen.value.workspaceRoot).toBe(await fs.realpath(rootASub));

      // Remote settings.save cannot overwrite host security policy flags
      await runHostServerCli(["--enable-remote", "--allow-root", rootA, "--restrict-folders"], {
        dirs,
        registerSignals: false,
        stdout: { write: () => true },
      });
      const loadedRemoteSettings = await rpc<{
        ok: boolean;
        value: Record<string, unknown>;
      }>(scopedInfo, "settings.load", {});
      expect(loadedRemoteSettings.ok).toBe(true);
      const savedRemote = await rpc<{
        ok: boolean;
        value: {
          remoteHostEnabled: boolean;
          remoteAllowAnyFolder: boolean;
          remoteAllowedRoots: string[];
        };
      }>(scopedInfo, "settings.save", {
        settings: {
          ...loadedRemoteSettings.value,
          remoteHostEnabled: false,
          remoteAllowAnyFolder: true,
          remoteAllowedRoots: [secretDir],
        },
      });
      expect(savedRemote.ok).toBe(true);
      expect(savedRemote.value.remoteHostEnabled).toBe(true);
      expect(savedRemote.value.remoteAllowAnyFolder).toBe(false);
      expect(savedRemote.value.remoteAllowedRoots).toEqual([await fs.realpath(rootA)]);

      // CLI --allow-root / --remove-root / --allow-any-folder / --list-roots
      await runHostServerCli(
        ["--allow-root", rootB, "--remove-root", rootA, "--allow-any-folder"],
        {
          dirs,
          registerSignals: false,
          stdout: { write: () => true },
        },
      );
      let listJson = "";
      await runHostServerCli(["--list-roots"], {
        dirs,
        registerSignals: false,
        stdout: {
          write(chunk: string | Uint8Array) {
            listJson += chunk.toString();
            return true;
          },
        },
      });
      const parsedRoots = JSON.parse(listJson) as {
        remoteHostEnabled: boolean;
        remoteAllowAnyFolder: boolean;
        remoteAllowedRoots: string[];
      };
      expect(parsedRoots.remoteHostEnabled).toBe(true);
      expect(parsedRoots.remoteAllowAnyFolder).toBe(true);
      expect(parsedRoots.remoteAllowedRoots).toEqual([await fs.realpath(rootB)]);

      // /api/health hides version & pid
      const healthRes = await fetch(`${scopedInfo.url}/api/health`);
      expect(await healthRes.json()).toEqual({ ok: true });

      // Relative traversal outside opened workspaceRoot fails cleanly
      const relTraversalRename = await rpc<{ ok: boolean; error: { _tag: string } }>(
        scopedInfo,
        "workspace.renamePath",
        { oldPath: "../../secret/private.md", newPath: path.join(rootASub, "stolen") },
      );
      expect(relTraversalRename.ok).toBe(false);
      expect(relTraversalRename.error._tag).toBe("PathEscapeError");

      // /api/asset rejects doc == workspaceRoot parent-dir escape & attaches nosniff + sandbox CSP
      const rootDocAsset = await fetch(
        `${scopedInfo.url}/api/asset?doc=${encodeURIComponent(rootASub)}&asset=sub.md`,
        { headers: { authorization: `Bearer ${scopedInfo.token}` } },
      );
      expect(rootDocAsset.status).toBe(403);

      const pngPath = path.join(rootASub, "dot.png");
      await fs.writeFile(pngPath, Buffer.from("iVBORw0KGgo=", "base64"));
      const okAsset = await fetch(
        `${scopedInfo.url}/api/asset?doc=${encodeURIComponent(path.join(rootASub, "doc.md"))}&asset=dot.png`,
        { headers: { authorization: `Bearer ${scopedInfo.token}` } },
      );
      expect(okAsset.status).toBe(200);
      expect(okAsset.headers.get("x-content-type-options")).toBe("nosniff");
      expect(okAsset.headers.get("content-security-policy")).toContain("sandbox");

      // Remote saveWindowSession isolates remote-hot-exit.json and rejects paths outside allowedRoots
      const badSess = await rpc<{ ok: boolean; error: { _tag: string } }>(
        scopedInfo,
        "settings.saveWindowSession",
        {
          session: {
            windowKey: "ws-other",
            workspaceRoot: secretDir,
            activeFilePath: null,
            tabs: [],
          },
        },
      );
      expect(badSess.ok).toBe(false);
      expect(badSess.error._tag).toBe("PathEscapeError");

      await fs.writeFile(path.join(rootASub, "doc.md"), "ok\n", "utf8");
      const okSess = await rpc<{ ok: boolean }>(scopedInfo, "settings.saveWindowSession", {
        session: {
          windowKey: "other-key-overridden",
          workspaceRoot: rootASub,
          activeFilePath: path.join(rootASub, "doc.md"),
          tabs: [],
        },
      });
      expect(okSess.ok).toBe(true);
      const desktopHotExitExists = await fs
        .stat(path.join(dirs.data, "hot-exit.json"))
        .then(() => true)
        .catch(() => false);
      expect(desktopHotExitExists).toBe(false);
      const remoteHotExitRaw = await fs.readFile(
        path.join(dirs.data, "remote-hot-exit.json"),
        "utf8",
      );
      const remoteHotExit = JSON.parse(remoteHotExitRaw) as {
        windows?: Array<{ workspaceRoot?: string | null }>;
      };
      const canonicalRootASub = await fs.realpath(rootASub);
      expect(remoteHotExit.windows?.some((w) => w.workspaceRoot === canonicalRootASub)).toBe(true);
    } finally {
      await scopedServer.stop();
    }
  });
});
