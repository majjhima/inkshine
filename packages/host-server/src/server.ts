import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import {
  type AppError,
  type ContentHash,
  type DirectoryEntry,
  type EditorSettings,
  type ExternalFileEvent,
  type HotExitWindow,
  type Result,
  type ReviewComment,
  err,
  ok,
} from "@inkshine/contracts";
import { LocalGitDiffAdapter } from "@inkshine/git-diff";
import { CentralReviewStore } from "@inkshine/review-store";
import {
  type AppDirectories,
  CentralSettingsStore,
  LinkIndex,
  WorkspaceWatcher,
  confinePath,
  createFileExclusive,
  isSubpath,
  listAllWorkspaceFiles,
  listWorkspaceTree,
  loadActiveThemePalette,
  movePathToCentralTrash,
  readFileSnapshot,
  renameConfinedPath,
  resolveAppDirectories,
  searchInWorkspace,
  statWorkspaceFile,
  writeFileAtomic,
} from "@inkshine/workspace-fs";

const MAX_RPC_BODY_BYTES = 32 * 1024 * 1024;
const SSE_KEEPALIVE_MS = 25_000;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 48731;

const ASSET_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

export interface HostServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly token?: string;
  readonly dirs?: AppDirectories;
  readonly initialWorkspaceRoot?: string | null;
  readonly allowedOrigins?: readonly string[];
  /** When non-null, remote clients are confined strictly to these folders and their subdirectories. */
  readonly allowedRoots?: readonly string[] | null;
}

export interface HostServerInfo {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly token: string;
}

export interface HostServerInstance {
  start(): Promise<HostServerInfo>;
  stop(): Promise<void>;
  getWorkspaceRoot(): string | null;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function windowKeyFor(workspaceRoot: string | null): string {
  if (workspaceRoot) {
    const hash = crypto.createHash("sha256").update(path.resolve(workspaceRoot)).digest("hex");
    return `ws-${hash.slice(0, 12)}`;
  }
  return "empty-default";
}

function isDirectory(targetPath: string): Promise<boolean> {
  return fs.promises.stat(targetPath).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

function isAllowedOrigin(originHeader: string, allowedOrigins: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  const normalized = parsed.origin.toLowerCase();
  if (allowedOrigins.some((allowed) => allowed.toLowerCase() === normalized)) {
    return true;
  }
  return (
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
  );
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_RPC_BODY_BYTES) {
      throw Object.assign(new Error("Request body exceeds 32 MB limit"), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("JSON body must be an object"), { statusCode: 400 });
  }
  return parsed as Record<string, unknown>;
}

function resolveCanonicalAllowedRoots(
  roots: readonly string[] | null | undefined,
): string[] | null {
  if (roots === null || roots === undefined) return null;
  const unique = new Set<string>();
  for (const raw of roots) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const real = fs.realpathSync(path.resolve(trimmed));
      if (fs.statSync(real).isDirectory()) {
        unique.add(real);
      }
    } catch {
      // Ignore missing or unreadable configured roots.
    }
  }
  return [...unique];
}

async function listSubdirectoriesFor(
  rawDir?: string,
  allowedRoots: readonly string[] | null = null,
): Promise<
  Result<
    {
      readonly currentPath: string;
      readonly parentPath: string | null;
      readonly entries: readonly DirectoryEntry[];
    },
    AppError
  >
> {
  if (allowedRoots !== null) {
    const trimmed = rawDir?.trim() ?? "";
    if (!trimmed) {
      const rootEntries: DirectoryEntry[] = [];
      for (const root of allowedRoots) {
        if (await isDirectory(root)) {
          rootEntries.push({ name: path.basename(root) || root, path: root });
        }
      }
      rootEntries.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
      );
      return ok({ currentPath: "", parentPath: null, entries: rootEntries });
    }

    if (allowedRoots.length === 0) {
      return err({ _tag: "PathEscapeError", path: trimmed, root: "(no remote folders allowed)" });
    }

    let matchedRoot: string | null = null;
    let currentPath: string | null = null;
    for (const root of allowedRoots) {
      const confined = await confinePath(root, trimmed);
      if (confined.ok) {
        matchedRoot = root;
        currentPath = confined.value;
        break;
      }
    }
    if (!matchedRoot || !currentPath) {
      return err({ _tag: "PathEscapeError", path: trimmed, root: allowedRoots.join(", ") });
    }

    try {
      const entries = await fs.promises.readdir(currentPath, { withFileTypes: true });
      const dirs: DirectoryEntry[] = [];
      for (const entry of entries) {
        if (entry.name.startsWith(".Trash")) continue;
        const fullPath = path.join(currentPath, entry.name);
        let isDir = entry.isDirectory();
        if (!isDir && entry.isSymbolicLink()) {
          isDir = await isDirectory(fullPath);
        }
        if (!isDir) continue;
        const entryConfined = await confinePath(matchedRoot, fullPath);
        if (entryConfined.ok) {
          dirs.push({ name: entry.name, path: entryConfined.value });
        }
      }
      dirs.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
      );
      const isAtRoot = currentPath === matchedRoot;
      const parent = isAtRoot ? "" : path.dirname(currentPath);
      return ok({
        currentPath,
        parentPath: parent === currentPath ? null : parent,
        entries: dirs,
      });
    } catch (cause) {
      return err({ _tag: "IoError", path: currentPath, cause: String(cause) });
    }
  }

  const candidate = rawDir && rawDir.trim().length > 0 ? rawDir.trim() : os.homedir();
  const currentPath = path.resolve(candidate);
  try {
    const entries = await fs.promises.readdir(currentPath, { withFileTypes: true });
    const dirs: DirectoryEntry[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".Trash")) continue;
      const fullPath = path.join(currentPath, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        // Termux exposes ~/storage/shared and ~/storage/downloads via symlinks.
        isDir = await isDirectory(fullPath);
      }
      if (isDir) {
        dirs.push({ name: entry.name, path: fullPath });
      }
    }
    dirs.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    );
    const parent = path.dirname(currentPath);
    return ok({
      currentPath,
      parentPath: parent === currentPath ? null : parent,
      entries: dirs,
    });
  } catch (cause) {
    return err({ _tag: "IoError", path: currentPath, cause: String(cause) });
  }
}

export function createInkshineHostServer(options: HostServerOptions = {}): HostServerInstance {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;
  const token = options.token ?? crypto.randomBytes(32).toString("hex");
  const expectedTokenDigest = sha256Buffer(token);
  const dirs = options.dirs ?? resolveAppDirectories();
  const allowedOrigins = options.allowedOrigins ?? ["https://appassets.androidplatform.net"];
  const allowedRoots = resolveCanonicalAllowedRoots(options.allowedRoots);

  const settingsStore = new CentralSettingsStore(
    dirs,
    allowedRoots !== null ? { hotExitFileName: "remote-hot-exit.json" } : undefined,
  );
  const gitDiffAdapter = new LocalGitDiffAdapter();
  const reviewStore = new CentralReviewStore(dirs);
  const linkIndex = new LinkIndex();
  const watcher = new WorkspaceWatcher();

  let workspaceRoot: string | null = options.initialWorkspaceRoot
    ? path.resolve(options.initialWorkspaceRoot)
    : null;
  if (workspaceRoot && allowedRoots !== null) {
    const matched = findSyncAllowedRoot(workspaceRoot, allowedRoots);
    workspaceRoot = matched;
  }
  let windowKey = windowKeyFor(workspaceRoot);
  let currentSettingsCache: EditorSettings | null = null;

  if (workspaceRoot) {
    watcher.watchRoot(workspaceRoot);
  }

  const sseClients = new Set<http.ServerResponse>();
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  let server: http.Server | null = null;

  const broadcastExternalEvent = (event: ExternalFileEvent) => {
    const payload = `event: external-file\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(payload);
      }
    }
  };
  const stopWatcherListener = watcher.onEvent(broadcastExternalEvent);

  function isAuthorized(req: http.IncomingMessage): boolean {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
    const provided = authHeader.slice("Bearer ".length).trim();
    if (!provided) return false;
    return crypto.timingSafeEqual(sha256Buffer(provided), expectedTokenDigest);
  }

  function findSyncAllowedRoot(targetPath: string, roots: readonly string[]): string | null {
    try {
      const real = fs.realpathSync(targetPath);
      for (const root of roots) {
        const rel = path.relative(root, real);
        if (isSubpath(rel)) {
          return real;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async function confineToAllowedRoots(
    targetPath: string,
  ): Promise<
    Result<{ readonly matchedRoot: string | null; readonly resolvedPath: string }, AppError>
  > {
    if (allowedRoots === null) {
      return ok({ matchedRoot: null, resolvedPath: path.resolve(targetPath) });
    }
    if (allowedRoots.length === 0) {
      return err({
        _tag: "PathEscapeError",
        path: targetPath,
        root: "(no remote folders allowed)",
      });
    }
    if (!path.isAbsolute(targetPath)) {
      return err({ _tag: "PathEscapeError", path: targetPath, root: allowedRoots.join(", ") });
    }
    for (const root of allowedRoots) {
      const confined = await confinePath(root, targetPath);
      if (confined.ok) {
        return ok({ matchedRoot: root, resolvedPath: confined.value });
      }
    }
    return err({ _tag: "PathEscapeError", path: targetPath, root: allowedRoots.join(", ") });
  }

  async function confineRootArg(rawRoot: string): Promise<Result<string, AppError>> {
    if (workspaceRoot) return confinePath(workspaceRoot, rawRoot);
    const allowed = await confineToAllowedRoots(rawRoot);
    return allowed.ok ? ok(allowed.value.resolvedPath) : allowed;
  }

  async function resolveOperationScopeRoot(
    targetPath: string,
  ): Promise<Result<string | null, AppError>> {
    if (workspaceRoot) return ok(workspaceRoot);
    if (allowedRoots === null) return ok(null);
    const allowed = await confineToAllowedRoots(targetPath);
    if (!allowed.ok) return allowed;
    return ok(allowed.value.matchedRoot);
  }

  async function dispatchRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "context.getInitial":
        return {
          windowKey,
          workspaceRoot,
          initialFiles: [],
        };

      case "workspace.getRoot":
        return workspaceRoot;

      case "workspace.listTree": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return listWorkspaceTree(confined.value);
      }

      case "workspace.listAllFiles": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return listAllWorkspaceFiles(confined.value);
      }

      case "workspace.readFile": {
        const fp = String(params.filePath ?? "");
        const scope = await resolveOperationScopeRoot(fp);
        if (!scope.ok) return scope;
        return readFileSnapshot(fp, scope.value);
      }

      case "workspace.statFile": {
        const fp = String(params.filePath ?? "");
        const scope = await resolveOperationScopeRoot(fp);
        if (!scope.ok) return scope;
        return statWorkspaceFile(fp, scope.value);
      }

      case "workspace.writeFile": {
        const fp = String(params.filePath ?? "");
        const scope = await resolveOperationScopeRoot(fp);
        if (!scope.ok) return scope;
        return writeFileAtomic(
          fp,
          String(params.content ?? ""),
          (params.expectedHash as ContentHash | null | undefined) ?? null,
          {
            rootDir: scope.value,
            onOwnWrite: (abs) => watcher.markOwnWrite(abs),
          },
        );
      }

      case "workspace.createFile": {
        const fp = String(params.filePath ?? "");
        const scope = await resolveOperationScopeRoot(fp);
        if (!scope.ok) return scope;
        return createFileExclusive(
          fp,
          typeof params.initialContent === "string" ? params.initialContent : "",
          scope.value,
        );
      }

      case "workspace.renamePath": {
        const oldPath = String(params.oldPath ?? "");
        const newPath = String(params.newPath ?? "");
        if (!workspaceRoot && allowedRoots !== null) {
          const oldCheck = await confineToAllowedRoots(oldPath);
          if (!oldCheck.ok) return oldCheck;
          const newCheck = await confineToAllowedRoots(newPath);
          if (!newCheck.ok) return newCheck;
          if (
            oldCheck.value.resolvedPath === oldCheck.value.matchedRoot ||
            newCheck.value.resolvedPath === newCheck.value.matchedRoot
          ) {
            return err({
              _tag: "PathEscapeError",
              path: oldCheck.value.resolvedPath === oldCheck.value.matchedRoot ? oldPath : newPath,
              root: oldCheck.value.matchedRoot ?? "(allowed roots)",
            });
          }
          return renameConfinedPath(oldCheck.value.resolvedPath, newCheck.value.resolvedPath, null);
        }
        const oldScope = await resolveOperationScopeRoot(oldPath);
        if (!oldScope.ok) return oldScope;
        return renameConfinedPath(oldPath, newPath, oldScope.value);
      }

      case "workspace.trashPath": {
        const fp = String(params.targetPath ?? "");
        if (!workspaceRoot && allowedRoots !== null) {
          const fpCheck = await confineToAllowedRoots(fp);
          if (!fpCheck.ok) return fpCheck;
          if (fpCheck.value.resolvedPath === fpCheck.value.matchedRoot) {
            return err({
              _tag: "PathEscapeError",
              path: fp,
              root: fpCheck.value.matchedRoot ?? "(allowed roots)",
            });
          }
          return movePathToCentralTrash(
            fpCheck.value.resolvedPath,
            path.join(dirs.data, "trash"),
            null,
          );
        }
        const scope = await resolveOperationScopeRoot(fp);
        if (!scope.ok) return scope;
        return movePathToCentralTrash(fp, path.join(dirs.data, "trash"), scope.value);
      }

      case "workspace.search": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        const opts =
          params.options && typeof params.options === "object"
            ? (params.options as { caseSensitive?: boolean; maxResults?: number })
            : {};
        return searchInWorkspace(confined.value, String(params.query ?? ""), opts);
      }

      case "workspace.listBacklinks": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return linkIndex.backlinks(confined.value, String(params.filePath ?? ""));
      }

      case "workspace.listSubdirectories":
        return listSubdirectoriesFor(
          typeof params.dirPath === "string" ? params.dirPath : undefined,
          allowedRoots,
        );

      case "settings.load": {
        const res = await settingsStore.loadSettings();
        if (res.ok) currentSettingsCache = res.value;
        return res;
      }

      case "settings.save": {
        // Remote clients must never elevate or modify host remote-access policy settings.
        const existingRes = await settingsStore.loadSettings();
        if (!existingRes.ok) return existingRes;
        const incoming = params.settings as EditorSettings;
        const sanitizedSettings: EditorSettings = {
          ...incoming,
          remoteHostEnabled: existingRes.value.remoteHostEnabled,
          remoteAllowedRoots: existingRes.value.remoteAllowedRoots,
          remoteAllowAnyFolder: existingRes.value.remoteAllowAnyFolder,
        };
        const res = await settingsStore.saveSettings(sanitizedSettings);
        if (res.ok) currentSettingsCache = res.value;
        return res;
      }

      case "settings.loadWindowSession": {
        const reqKey = String(params.windowKey ?? "");
        if (allowedRoots !== null && reqKey !== windowKey) {
          return ok(null);
        }
        const res = await settingsStore.loadWindowSession(reqKey);
        if (!res.ok || !res.value || allowedRoots === null) return res;
        const session = res.value;
        if (session.workspaceRoot && !(await confineToAllowedRoots(session.workspaceRoot)).ok) {
          return ok(null);
        }
        const safeTabs: HotExitWindow["tabs"][number][] = [];
        for (const t of session.tabs) {
          if ((await confineToAllowedRoots(t.filePath)).ok) {
            safeTabs.push(t);
          }
        }
        const safeActive =
          session.activeFilePath && (await confineToAllowedRoots(session.activeFilePath)).ok
            ? session.activeFilePath
            : null;
        return ok({ ...session, activeFilePath: safeActive, tabs: safeTabs });
      }

      case "settings.saveWindowSession": {
        const raw = params.session;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return err({ _tag: "ValidationError", message: "Invalid window session payload" });
        }
        const candidate = { ...(raw as Record<string, unknown>) };
        if (allowedRoots !== null) {
          candidate.windowKey = windowKey;
          if (typeof candidate.workspaceRoot === "string" && candidate.workspaceRoot) {
            const rootCheck = await confineToAllowedRoots(candidate.workspaceRoot);
            if (!rootCheck.ok) return rootCheck;
            candidate.workspaceRoot = rootCheck.value.resolvedPath;
          }
          if (typeof candidate.activeFilePath === "string" && candidate.activeFilePath) {
            const activeCheck = await confineToAllowedRoots(candidate.activeFilePath);
            if (!activeCheck.ok) return activeCheck;
            candidate.activeFilePath = activeCheck.value.resolvedPath;
          }
          if (!Array.isArray(candidate.tabs)) {
            return err({ _tag: "ValidationError", message: "Invalid session tabs array" });
          }
          const confinedTabs: unknown[] = [];
          for (const rawTab of candidate.tabs) {
            if (!rawTab || typeof rawTab !== "object" || Array.isArray(rawTab)) {
              return err({ _tag: "ValidationError", message: "Invalid session tab entry" });
            }
            const tabObj = rawTab as Record<string, unknown>;
            if (typeof tabObj.filePath !== "string") {
              return err({ _tag: "ValidationError", message: "Missing tab filePath" });
            }
            const tabCheck = await confineToAllowedRoots(tabObj.filePath);
            if (!tabCheck.ok) return tabCheck;
            confinedTabs.push({ ...tabObj, filePath: tabCheck.value.resolvedPath });
          }
          candidate.tabs = confinedTabs;
        }
        return settingsStore.saveWindowSession(candidate as unknown as HotExitWindow);
      }

      case "theme.getActive": {
        if (!currentSettingsCache) {
          const loaded = await settingsStore.loadSettings();
          if (loaded.ok) currentSettingsCache = loaded.value;
        }
        return loadActiveThemePalette(currentSettingsCache?.theme ?? "omarchy");
      }

      case "workspaces.list": {
        const res = await settingsStore.loadKnownWorkspaces();
        if (!res.ok) return res;
        if (allowedRoots === null) {
          return ok(
            await Promise.all(
              res.value.map(async (w) => ({ ...w, exists: await isDirectory(w.path) })),
            ),
          );
        }
        const entriesByPath = new Map<
          string,
          { path: string; lastOpenedAt: number; exists: boolean }
        >();
        for (const w of res.value) {
          const allowed = await confineToAllowedRoots(w.path);
          if (!allowed.ok) continue;
          const abs = allowed.value.resolvedPath;
          if (!entriesByPath.has(abs)) {
            entriesByPath.set(abs, {
              path: abs,
              lastOpenedAt: w.lastOpenedAt,
              exists: await isDirectory(abs),
            });
          }
        }
        for (const root of allowedRoots) {
          if (!entriesByPath.has(root)) {
            entriesByPath.set(root, {
              path: root,
              lastOpenedAt: 0,
              exists: await isDirectory(root),
            });
          }
        }
        return ok([...entriesByPath.values()]);
      }

      case "workspaces.forget": {
        const rawFolder = String(params.folderPath ?? "");
        if (allowedRoots !== null) {
          const allowed = await confineToAllowedRoots(rawFolder);
          if (!allowed.ok) return allowed;
          return settingsStore.forgetWorkspace(allowed.value.resolvedPath);
        }
        return settingsStore.forgetWorkspace(rawFolder);
      }

      case "workspaces.open": {
        const rawFolder = String(params.folderPath ?? "");
        if (!rawFolder) return err({ _tag: "ValidationError", message: "Missing folderPath" });
        const allowed = await confineToAllowedRoots(rawFolder);
        if (!allowed.ok) return allowed;
        const root = allowed.value.resolvedPath;
        if (!(await isDirectory(root))) {
          return err({ _tag: "NotFoundError", path: root });
        }
        watcher.close();
        watcher.watchRoot(root);
        workspaceRoot = root;
        windowKey = windowKeyFor(root);
        await settingsStore.rememberWorkspace(root);
        return ok({ windowKey, workspaceRoot: root });
      }

      case "git.isRepo": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return false;
        return gitDiffAdapter.isGitRepo(confined.value);
      }

      case "git.workingTreeStats": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return gitDiffAdapter.getWorkingTreeStats(confined.value);
      }

      case "git.fileDiffPair": {
        const rootArg = String(params.rootPath ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return gitDiffAdapter.getFileDiffPair(confined.value, String(params.filePath ?? ""));
      }

      case "review.list": {
        const rootArg = String(params.projectRoot ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return reviewStore.listComments(confined.value);
      }

      case "review.add": {
        const rootArg = String(params.projectRoot ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return reviewStore.addComment(
          confined.value,
          params.input as Omit<
            ReviewComment,
            | "id"
            | "schemaVersion"
            | "projectRoot"
            | "excerptHash"
            | "status"
            | "createdAt"
            | "updatedAt"
          >,
        );
      }

      case "review.setStatus": {
        const rootArg = String(params.projectRoot ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return reviewStore.setStatus(
          confined.value,
          String(params.commentId ?? ""),
          params.status === "resolved" ? "resolved" : "open",
        );
      }

      case "review.delete": {
        const rootArg = String(params.projectRoot ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return reviewStore.deleteComment(confined.value, String(params.commentId ?? ""));
      }

      case "review.exportPrompt": {
        const rootArg = String(params.projectRoot ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return reviewStore.exportPrompt(
          confined.value,
          typeof params.filePath === "string" ? params.filePath : undefined,
        );
      }

      case "review.exportFile": {
        const rootArg = String(params.projectRoot ?? workspaceRoot ?? "");
        const confined = await confineRootArg(rootArg);
        if (!confined.ok) return confined;
        return reviewStore.exportReviewFile(
          confined.value,
          typeof params.filePath === "string" ? params.filePath : undefined,
        );
      }

      default:
        return err({ _tag: "UnsupportedError", message: `Unknown RPC method: ${method}` });
    }
  }

  async function handleAssetRequest(reqUrl: URL, res: http.ServerResponse): Promise<void> {
    const docParam = reqUrl.searchParams.get("doc");
    const assetParam = reqUrl.searchParams.get("asset");
    if (!docParam || !assetParam) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Missing asset parameters");
      return;
    }

    let resolvedDocPath = path.resolve(docParam);
    if (workspaceRoot) {
      const confinedDoc = await confinePath(workspaceRoot, docParam, { disallowRoot: true });
      if (!confinedDoc.ok) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden document path");
        return;
      }
      resolvedDocPath = confinedDoc.value;
    } else if (allowedRoots !== null) {
      const allowedDoc = await confineToAllowedRoots(docParam);
      if (!allowedDoc.ok || allowedDoc.value.resolvedPath === allowedDoc.value.matchedRoot) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden document path");
        return;
      }
      resolvedDocPath = allowedDoc.value.resolvedPath;
    }

    const docDir = path.dirname(resolvedDocPath);
    const confinedAsset = await confinePath(docDir, assetParam, { disallowRoot: true });
    if (!confinedAsset.ok) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Forbidden asset path");
      return;
    }
    if (workspaceRoot) {
      const wsAsset = await confinePath(workspaceRoot, confinedAsset.value, { disallowRoot: true });
      if (!wsAsset.ok) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden asset path");
        return;
      }
    }
    if (allowedRoots !== null) {
      const assetAllowed = await confineToAllowedRoots(confinedAsset.value);
      if (!assetAllowed.ok) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden asset path");
        return;
      }
    }

    try {
      const stat = await fs.promises.stat(confinedAsset.value);
      if (!stat.isFile() || stat.size > MAX_RPC_BODY_BYTES) {
        res.writeHead(stat.isFile() ? 413 : 404, { "content-type": "text/plain; charset=utf-8" });
        res.end(stat.isFile() ? "Asset too large" : "Not found");
        return;
      }
      const data = await fs.promises.readFile(confinedAsset.value);
      const ext = path.extname(confinedAsset.value).toLowerCase();
      res.writeHead(200, {
        "content-type": ASSET_MIME_TYPES[ext] ?? "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      });
      res.end(data);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  }

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (typeof origin === "string" && !isAllowedOrigin(origin, allowedOrigins)) {
      sendJson(res, 403, { error: "Forbidden origin" });
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: "Malformed URL" });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write('event: ready\ndata: {"ok":true}\n\n');
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/asset") {
      await handleAssetRequest(reqUrl, res);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/rpc") {
      try {
        const body = await readJsonBody(req);
        const method = typeof body.method === "string" ? body.method : "";
        const params =
          body.params && typeof body.params === "object" && !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : {};
        if (!method) {
          sendJson(res, 400, { error: "Missing method" });
          return;
        }
        const result = await dispatchRpc(method, params);
        sendJson(res, 200, { result });
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode ?? 500;
        const message = error instanceof Error ? error.message : String(error);
        sendJson(res, status, { error: message });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  }

  return {
    async start(): Promise<HostServerInfo> {
      if (server) {
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : requestedPort;
        return { host, port: boundPort, url: `http://${host}:${boundPort}`, token };
      }

      server = http.createServer((req, res) => {
        void handleRequest(req, res);
      });

      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server?.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server?.off("error", onError);
          resolve();
        };
        server?.once("error", onError);
        server?.once("listening", onListening);
        server?.listen(requestedPort, host);
      });

      keepaliveTimer = setInterval(() => {
        for (const client of sseClients) {
          if (!client.writableEnded) {
            client.write(": keepalive\n\n");
          }
        }
      }, SSE_KEEPALIVE_MS);
      keepaliveTimer.unref?.();

      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : requestedPort;
      return {
        host,
        port: boundPort,
        url: `http://${host}:${boundPort}`,
        token,
      };
    },

    async stop(): Promise<void> {
      stopWatcherListener();
      watcher.close();
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      for (const client of sseClients) {
        if (!client.writableEnded) client.end();
      }
      sseClients.clear();

      if (server) {
        const activeServer = server;
        server = null;
        await new Promise<void>((resolve) => {
          activeServer.close(() => resolve());
        });
      }
    },

    getWorkspaceRoot(): string | null {
      return workspaceRoot;
    },
  };
}
