import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AppError,
  type AppRuntimeInfo,
  type ContentHash,
  type EditorSettings,
  type HostConnectionMode,
  type HostConnectionState,
  type HostConnectionStatus,
  type HotExitWindow,
  type PendingCreateFileRequest,
  type Result,
  type ReviewComment,
  type SshAuthRequired,
  type SshConnectRequest,
  type SshDisconnectReason,
  type SshHostProfile,
  type SshReconnectRequest,
  err,
  ok,
} from "@inkshine/contracts";
import { LocalGitDiffAdapter } from "@inkshine/git-diff";
import { CentralReviewStore } from "@inkshine/review-store";
import {
  CentralSettingsStore,
  LinkIndex,
  WorkspaceWatcher,
  canonicalizePath,
  confinePath,
  createFileExclusive,
  listAllWorkspaceFiles,
  listWorkspaceTree,
  loadActiveThemePalette,
  movePathToCentralTrash,
  readFileSnapshot,
  renameConfinedPath,
  resolveAppDirectories,
  searchInWorkspace,
  statWorkspaceFile,
  watchOmarchyTheme,
  writeFileAtomic,
} from "@inkshine/workspace-fs";
import { syncDesktopIntegration } from "./desktop-integration.ts";
import { DesktopSshController } from "./desktop-ssh-controller.ts";
import { DesktopSshStore, resolveSshConnectWorkspace } from "./desktop-ssh-store.ts";
import type { ElectronBrowserWindow, ElectronModule } from "./electron-types.ts";
import { HttpHostClient, normalizeRemoteHttpUrl } from "./http-host-client.ts";
import { type CliOpenMessage, getControlSocketPath, startControlServer } from "./ipc-socket.ts";
import { parseElectronLaunchArgs } from "./launch-args.ts";
import {
  resolveBundledHostScriptPath,
  resolveRemoteHostShimPath,
  syncRemoteHostShim,
} from "./remote-host-shim.ts";
import { selectWindowsToRestore } from "./restore-policy.ts";
import {
  isPackagedElectronBundle,
  resolveShellAppVersion,
  resolveShellDistribution,
} from "./runtime-info.ts";
import {
  type ClassifiedCliFile,
  isPathWithinWorkspace,
  planCliFileTargets,
  planMissingCliFileTargets,
} from "./workspace-resolution.ts";

// Loaded via runtime require so Electron's built-in module resolves cleanly
const electron = require("electron") as ElectronModule;
const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } = electron;

declare const __INKSHINE_VERSION__: string | undefined;

const packagedBundle = isPackagedElectronBundle({
  appIsPackaged: app.isPackaged,
  defaultApp: (process as { defaultApp?: boolean }).defaultApp,
});

function resolveAppVersion(): string {
  return resolveShellAppVersion({
    packagedBundle,
    electronAppVersion: typeof app.getVersion === "function" ? app.getVersion() : undefined,
    bundledVersion: typeof __INKSHINE_VERSION__ === "string" ? __INKSHINE_VERSION__ : undefined,
  });
}

function resolveDistribution(): AppRuntimeInfo["distribution"] {
  return resolveShellDistribution({
    packagedBundle,
    platform: process.platform,
    env: process.env,
    dirName: __dirname,
  });
}

function buildRuntimeInfo(): AppRuntimeInfo {
  const appVersion = resolveAppVersion();
  const versions = process.versions as Record<string, string | undefined>;
  return {
    appVersion,
    distribution: resolveDistribution(),
    ...(versions.electron ? { electronVersion: versions.electron } : {}),
    ...(versions.chrome ? { chromiumVersion: versions.chrome } : {}),
    ...(versions.node ? { nodeVersion: versions.node } : {}),
  };
}

const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
async function openSafeExternalUrl(rawUrl: string): Promise<void> {
  try {
    const parsed = new URL(rawUrl);
    if (!SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return;
    await shell?.openExternal(parsed.toString());
  } catch {
    // Ignore malformed URLs
  }
}

app.setName("inkshine");
app.commandLine.appendSwitch("ozone-platform-hint", "auto");
app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "inkshine-asset",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

interface ManagedWindow {
  // Mutable: "open folder here" or remote connect re-roots an existing window
  windowKey: string;
  workspaceRoot: string | null;
  readonly browserWindow: ElectronBrowserWindow;
  readonly watcher: WorkspaceWatcher;
  initialFiles: string[];
  pendingCreateFiles?: PendingCreateFileRequest[];
  contextRequested: boolean;
  skipFlush?: boolean;
  remoteClient: HttpHostClient | null;
  connectionMode: HostConnectionMode;
  connectionStatus: HostConnectionStatus;
  connectionDetail?: string;
  sshTarget?: string;
  remoteUrl?: string;
  sshProfileId?: string;
  lastSshConnectRequest?: SshConnectRequest;
  lastSshUsedPassword?: boolean;
  sshDisconnectReason?: SshDisconnectReason;
  sshReconnectTrigger: number;
  sshReconnectInFlight: boolean;
  // Set by the close handshake: the renderer has saved its tabs and session
  onFlushed?: () => void;
}

const dirs = resolveAppDirectories();
let quitting = false;
const settingsStore = new CentralSettingsStore(dirs);
const sshStore = new DesktopSshStore(dirs);
const sshController = new DesktopSshController(sshStore);
const gitDiffAdapter = new LocalGitDiffAdapter();
const reviewStore = new CentralReviewStore(dirs);
const linkIndex = new LinkIndex();
const windowsByWebContents = new Map<number, ManagedWindow>();
const windowsByWorkspace = new Map<string, ManagedWindow>();
let currentSettingsCache: EditorSettings | null = null;
let knownWorkspaceRootsCache: string[] = [];
let stopThemeWatch: (() => void) | null = null;

function samePathKey(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function rememberWorkspaceAndCache(root: string): Promise<Result<void, AppError>> {
  const normalized = canonicalizePath(root);
  knownWorkspaceRootsCache = [
    normalized,
    ...knownWorkspaceRootsCache.filter((existing) => !samePathKey(existing, normalized)),
  ];
  return settingsStore.rememberWorkspace(normalized);
}

function forgetWorkspaceAndCache(root: string): Promise<Result<void, AppError>> {
  const resolved = path.resolve(root);
  const canonical = canonicalizePath(root);
  knownWorkspaceRootsCache = knownWorkspaceRootsCache.filter(
    (existing) =>
      !samePathKey(existing, root) &&
      !samePathKey(existing, resolved) &&
      !samePathKey(existing, canonical),
  );
  return settingsStore.forgetWorkspace(root);
}

async function loadKnownWorkspaceRootsCache(): Promise<void> {
  const res = await settingsStore.loadKnownWorkspaces();
  if (!res.ok) return;
  const merged = [...knownWorkspaceRootsCache];
  for (const ws of res.value) {
    const resolved = path.resolve(ws.path);
    if (!merged.some((existing) => samePathKey(existing, resolved))) {
      merged.push(resolved);
    }
  }
  knownWorkspaceRootsCache = merged;
}

function sanitizeSshRequest(req: SshConnectRequest): SshConnectRequest {
  return {
    ...(req.profileId ? { profileId: req.profileId } : {}),
    ...(req.name ? { name: req.name } : {}),
    host: req.host,
    ...(req.port !== undefined ? { port: req.port } : {}),
    ...(req.username ? { username: req.username } : {}),
    ...(req.keyId ? { keyId: req.keyId } : {}),
    ...(req.proxyJump ? { proxyJump: req.proxyJump } : {}),
    ...(req.workspace ? { workspace: req.workspace } : {}),
    ...(req.remotePlatform ? { remotePlatform: req.remotePlatform } : {}),
  };
}

function resolveDesktopReconnectRequest(managed: ManagedWindow): SshConnectRequest | null {
  if (managed.lastSshConnectRequest?.host?.trim()) {
    return sanitizeSshRequest(managed.lastSshConnectRequest);
  }
  const profileId = managed.sshProfileId?.trim();
  if (!profileId) return null;
  const profile = sshStore.findProfile(profileId);
  if (!profile) return null;
  const rememberedWorkspace = resolveSshConnectWorkspace(undefined, profile);
  return {
    profileId: profile.id,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    username: profile.username,
    ...(profile.keyId ? { keyId: profile.keyId } : {}),
    ...(profile.proxyJump ? { proxyJump: profile.proxyJump } : {}),
    ...(rememberedWorkspace ? { workspace: rememberedWorkspace } : {}),
    remotePlatform: profile.remotePlatform,
  };
}

function isDisconnectedRemote(managed?: ManagedWindow): boolean {
  return Boolean(managed && managed.connectionMode !== "local" && !managed.remoteClient);
}

function disconnectedRemoteError(managed?: ManagedWindow): Result<never, AppError> {
  const mode = managed?.connectionMode ?? "ssh";
  return err({
    _tag: "IoError",
    path: mode,
    cause: `${mode.toUpperCase()} connection is disconnected. Reconnect to continue.`,
  });
}

function buildWindowConnectionState(managed?: ManagedWindow): HostConnectionState {
  const mode = managed?.connectionMode ?? "local";
  if (mode !== "ssh" || !managed) {
    return {
      mode,
      status: managed?.connectionStatus ?? "connected",
      ...(mode === "remote" && managed?.remoteUrl ? { serverUrl: managed.remoteUrl } : {}),
      ...(managed?.connectionDetail ? { detail: managed.connectionDetail } : {}),
    };
  }
  const reconnectReq = resolveDesktopReconnectRequest(managed);
  const keyId = reconnectReq?.keyId?.trim() || undefined;
  const keyMeta = keyId ? sshStore.findKey(keyId) : null;
  let authRequired: SshAuthRequired | undefined;
  if (reconnectReq) {
    if (keyId) {
      authRequired = keyMeta?.encrypted ? "passphrase" : "none";
    } else {
      authRequired = managed.lastSshUsedPassword ? "password" : "none";
    }
  }
  return {
    mode,
    status: managed.connectionStatus,
    ...(managed.connectionDetail ? { detail: managed.connectionDetail } : {}),
    ...(managed.sshTarget ? { sshTarget: managed.sshTarget } : {}),
    ...(managed.sshProfileId ? { sshProfileId: managed.sshProfileId } : {}),
    sshReconnectAvailable: Boolean(reconnectReq),
    ...(managed.sshDisconnectReason ? { sshDisconnectReason: managed.sshDisconnectReason } : {}),
    ...(keyId ? { sshKeyId: keyId } : {}),
    ...(keyMeta?.name ? { sshKeyName: keyMeta.name } : {}),
    ...(authRequired ? { sshAuthRequired: authRequired } : {}),
    ...(managed.sshReconnectTrigger > 0
      ? { sshReconnectTrigger: managed.sshReconnectTrigger }
      : {}),
  };
}

function emitWindowConnectionState(managed: ManagedWindow): void {
  if (!managed.browserWindow.isDestroyed()) {
    managed.browserWindow.webContents.send(
      "connection:state-changed",
      buildWindowConnectionState(managed),
    );
  }
}

function syncDesktopRemoteHostShim(enabled: boolean): void {
  try {
    syncRemoteHostShim({
      enabled,
      dirs,
      bundledHostScriptPath: resolveBundledHostScriptPath(__dirname),
      execPath: process.execPath,
      platform: process.platform,
      homeDir: os.homedir(),
      env: process.env,
    });
  } catch {
    // Non-fatal if bundled host script is absent or shim directory is read-only.
  }
}

function remotePathBasename(p: string): string {
  return (
    p
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || p
  );
}

function windowKeyFor(workspaceRoot: string | null, fallbackFile?: string): string {
  if (workspaceRoot) {
    return `ws-${crypto.createHash("sha256").update(path.resolve(workspaceRoot)).digest("hex").slice(0, 12)}`;
  }
  if (fallbackFile) {
    return `file-${crypto.createHash("sha256").update(path.resolve(fallbackFile)).digest("hex").slice(0, 12)}`;
  }
  return "empty-default";
}

function isDirectory(p: string): Promise<boolean> {
  return fs.promises.stat(p).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

function isDirectorySync(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function classifyTargets(
  targets: readonly string[],
  cwd: string,
): {
  folders: string[];
  existingFiles: ClassifiedCliFile[];
  missingFiles: ClassifiedCliFile[];
} {
  const folders: string[] = [];
  const existingFiles: ClassifiedCliFile[] = [];
  const missingFiles: ClassifiedCliFile[] = [];
  for (const raw of targets) {
    if (!raw || raw.startsWith("--")) continue;
    const rawFilePath = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(cwd, raw);
    const abs = canonicalizePath(rawFilePath);
    try {
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) folders.push(abs);
      else existingFiles.push({ filePath: abs, rawFilePath });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") {
        try {
          fs.lstatSync(abs);
          // Dangling symlink exists on disk -> let normal open handle/report it
          existingFiles.push({ filePath: abs, rawFilePath });
        } catch {
          missingFiles.push({ filePath: abs, rawFilePath });
        }
      } else {
        existingFiles.push({ filePath: abs, rawFilePath });
      }
    }
  }
  return { folders, existingFiles, missingFiles };
}

function appendUniquePaths(target: string[], additions: readonly string[]): void {
  for (const filePath of additions) {
    if (!target.some((existing) => samePathKey(existing, filePath))) {
      target.push(filePath);
    }
  }
}

function appendUniqueCreateRequests(
  target: PendingCreateFileRequest[],
  additions: readonly PendingCreateFileRequest[],
): void {
  for (const req of additions) {
    const reqKey = canonicalizePath(req.filePath);
    if (!target.some((existing) => samePathKey(canonicalizePath(existing.filePath), reqKey))) {
      target.push(req);
    }
  }
}

function createEditorWindow(
  workspaceRoot: string | null,
  initialFiles: string[],
  options?: { readonly pendingCreateFiles?: readonly PendingCreateFileRequest[] },
): ManagedWindow {
  const normalizedRoot = workspaceRoot ? canonicalizePath(workspaceRoot) : null;
  const normalizedInitialFiles = initialFiles.map((f) => canonicalizePath(f));
  const pendingCreateFiles = options?.pendingCreateFiles ? [...options.pendingCreateFiles] : [];
  if (normalizedRoot) {
    void rememberWorkspaceAndCache(normalizedRoot);
    const existing = windowsByWorkspace.get(normalizedRoot);
    if (existing && !existing.browserWindow.isDestroyed()) {
      existing.browserWindow.show();
      existing.browserWindow.focus();
      if (normalizedInitialFiles.length > 0) {
        if (existing.contextRequested) {
          existing.browserWindow.webContents.send("window:open-paths", normalizedInitialFiles);
        } else {
          appendUniquePaths(existing.initialFiles, normalizedInitialFiles);
        }
      }
      if (pendingCreateFiles.length > 0) {
        if (existing.contextRequested) {
          existing.browserWindow.webContents.send(
            "window:confirm-create-files",
            pendingCreateFiles,
          );
        } else {
          const merged = existing.pendingCreateFiles ?? [];
          appendUniqueCreateRequests(merged, pendingCreateFiles);
          existing.pendingCreateFiles = merged;
        }
      }
      return existing;
    }
  }

  const key = windowKeyFor(
    normalizedRoot,
    normalizedInitialFiles[0] ?? pendingCreateFiles[0]?.filePath,
  );
  const uiDistHtml = path.resolve(__dirname, "..", "..", "ui", "dist", "index.html");
  const preloadPath = path.resolve(__dirname, "preload.cjs");
  const iconPath = path.resolve(__dirname, "..", "assets", "inkshine.png");
  const devUrl = packagedBundle ? undefined : process.env.INKSHINE_DEV_URL;

  const bw = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 640,
    minHeight: 420,
    frame: false,
    title: normalizedRoot ? `Inkshine — ${path.basename(normalizedRoot)}` : "Inkshine",
    backgroundColor: "#181a1f",
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  bw.webContents.setWindowOpenHandler?.(({ url }) => {
    void openSafeExternalUrl(url);
    return { action: "deny" };
  });

  const allowedAppHref = pathToFileURL(uiDistHtml).href;
  const allowedDevOrigin = (() => {
    if (!devUrl) return null;
    try {
      return new URL(devUrl).origin;
    } catch {
      return null;
    }
  })();
  bw.webContents.on?.("will-navigate", (event, rawUrl) => {
    const ev = event as { preventDefault?: () => void } | undefined;
    const targetUrl = String(rawUrl ?? "");
    const allowed = allowedDevOrigin
      ? (() => {
          try {
            return new URL(targetUrl).origin === allowedDevOrigin;
          } catch {
            return false;
          }
        })()
      : targetUrl === allowedAppHref ||
        targetUrl.startsWith(`${allowedAppHref}#`) ||
        targetUrl.startsWith(`${allowedAppHref}?`);
    if (!allowed) {
      ev?.preventDefault?.();
      void openSafeExternalUrl(targetUrl);
    }
  });

  const watcher = new WorkspaceWatcher();
  if (normalizedRoot) {
    watcher.watchRoot(normalizedRoot);
  }
  watcher.onEvent((ev) => {
    if (!managed.remoteClient && !bw.isDestroyed()) {
      bw.webContents.send("workspace:external-event", ev);
    }
  });

  const managed: ManagedWindow = {
    windowKey: key,
    workspaceRoot: normalizedRoot,
    browserWindow: bw,
    watcher,
    initialFiles: normalizedInitialFiles,
    pendingCreateFiles,
    contextRequested: false,
    remoteClient: null,
    connectionMode: "local",
    connectionStatus: "connected",
    sshReconnectTrigger: 0,
    sshReconnectInFlight: false,
  };

  const webContentsId = bw.webContents.id;
  windowsByWebContents.set(webContentsId, managed);
  if (normalizedRoot) {
    windowsByWorkspace.set(normalizedRoot, managed);
  }

  const isUnconfirmedPendingLaunch = () =>
    !managed.workspaceRoot && (managed.pendingCreateFiles?.length ?? 0) > 0;

  // Let the renderer save dirty tabs and its session before the window goes away.
  let flushed = false;
  bw.on("close", (event) => {
    if (flushed || managed.skipFlush || isUnconfirmedPendingLaunch()) return;
    (event as { preventDefault(): void }).preventDefault();
    if (managed.onFlushed) return; // flush already in progress
    const finish = () => {
      if (flushed) return;
      flushed = true;
      if (!bw.isDestroyed()) bw.close();
      // A prevented close cancels app.quit(), so resume it
      if (quitting) app.quit();
    };
    managed.onFlushed = finish;
    setTimeout(finish, 3000); // a hung renderer must not block closing
    bw.webContents.send("window:flush");
  });

  bw.on("closed", () => {
    watcher.close();
    managed.remoteClient?.close();
    managed.remoteClient = null;
    windowsByWebContents.delete(webContentsId);
    // Closing the last window (or quitting) is not "closed": a bare launch should bring it back
    if (
      !quitting &&
      !managed.skipFlush &&
      !isUnconfirmedPendingLaunch() &&
      windowsByWebContents.size > 0 &&
      managed.connectionMode === "local"
    ) {
      void settingsStore.markWindowClosed(managed.windowKey);
    }
    if (
      managed.connectionMode === "local" &&
      managed.workspaceRoot &&
      windowsByWorkspace.get(managed.workspaceRoot) === managed
    ) {
      windowsByWorkspace.delete(managed.workspaceRoot);
    }
  });

  if (devUrl) {
    void bw.loadURL(devUrl);
  } else {
    void bw.loadFile(uiDistHtml);
  }

  return managed;
}

function handleOpenRequest(msg: CliOpenMessage): void {
  const { folders, existingFiles, missingFiles } = classifyTargets(msg.targets, msg.cwd);

  if (folders.length === 0 && existingFiles.length === 0 && missingFiles.length === 0) {
    const anyOpen = [...windowsByWebContents.values()][0];
    if (anyOpen && !anyOpen.browserWindow.isDestroyed()) {
      anyOpen.browserWindow.show();
      anyOpen.browserWindow.focus();
    } else {
      createEditorWindow(null, []);
    }
    return;
  }

  for (const folder of folders) {
    createEditorWindow(folder, []);
  }

  if (existingFiles.length > 0) {
    const openWorkspaceRoots: string[] = [];
    for (const [wsRoot, win] of windowsByWorkspace.entries()) {
      if (!win.browserWindow.isDestroyed()) {
        openWorkspaceRoots.push(wsRoot);
      }
    }

    const plan = planCliFileTargets({
      files: existingFiles,
      openWorkspaceRoots,
      knownWorkspaceRoots: knownWorkspaceRootsCache,
      exists: isDirectorySync,
    });

    for (const [wsRoot, groupFiles] of plan.openWindowFiles.entries()) {
      const owner = windowsByWorkspace.get(wsRoot);
      if (owner && !owner.browserWindow.isDestroyed()) {
        owner.browserWindow.show();
        owner.browserWindow.focus();
        if (owner.contextRequested) {
          owner.browserWindow.webContents.send("window:open-paths", groupFiles);
        } else {
          appendUniquePaths(owner.initialFiles, groupFiles);
        }
      } else {
        createEditorWindow(wsRoot, groupFiles);
      }
    }

    for (const [wsRoot, groupFiles] of plan.knownWorkspaceFiles.entries()) {
      createEditorWindow(wsRoot, groupFiles);
    }

    for (const [dir, dirFiles] of plan.orphanDirFiles.entries()) {
      createEditorWindow(dir, dirFiles);
    }
  }

  if (missingFiles.length > 0) {
    const openWorkspaceRoots: string[] = [];
    for (const [wsRoot, win] of windowsByWorkspace.entries()) {
      if (!win.browserWindow.isDestroyed()) {
        openWorkspaceRoots.push(wsRoot);
      }
    }

    const missingPlan = planMissingCliFileTargets({
      files: missingFiles,
      openWorkspaceRoots,
      knownWorkspaceRoots: knownWorkspaceRootsCache,
      exists: isDirectorySync,
    });

    for (const [wsRoot, targets] of missingPlan.openWindowPrompts.entries()) {
      const owner = windowsByWorkspace.get(wsRoot);
      if (owner && !owner.browserWindow.isDestroyed()) {
        const requests: PendingCreateFileRequest[] = targets.map((target) => ({
          filePath: target.filePath,
          workspaceRoot: target.workspaceRoot,
          isNewWorkspace: false,
          closeWindowOnCancel: false,
        }));
        owner.browserWindow.show();
        owner.browserWindow.focus();
        if (owner.contextRequested) {
          owner.browserWindow.webContents.send("window:confirm-create-files", requests);
        } else {
          const merged = owner.pendingCreateFiles ?? [];
          appendUniqueCreateRequests(merged, requests);
          owner.pendingCreateFiles = merged;
        }
      } else {
        const requests: PendingCreateFileRequest[] = targets.map((target) => ({
          filePath: target.filePath,
          workspaceRoot: target.workspaceRoot,
          isNewWorkspace: target.isNewWorkspace,
          closeWindowOnCancel: true,
        }));
        createEditorWindow(null, [], { pendingCreateFiles: requests });
      }
    }

    for (const targets of missingPlan.pendingLaunchPrompts.values()) {
      const requests: PendingCreateFileRequest[] = targets.map((target) => ({
        filePath: target.filePath,
        workspaceRoot: target.workspaceRoot,
        isNewWorkspace: target.isNewWorkspace,
        closeWindowOnCancel: true,
      }));
      createEditorWindow(null, [], { pendingCreateFiles: requests });
    }
  }
}

const MAX_ASSET_BYTES = 32 * 1024 * 1024;

function registerAssetProtocol(): void {
  protocol.handle("inkshine-asset", async (request) => {
    try {
      const url = new URL(request.url);
      const docPath = url.searchParams.get("doc");
      const relAsset = url.searchParams.get("asset");
      const winParam = url.searchParams.get("win");
      if (!docPath || !relAsset) {
        return new Response("Missing asset parameters", { status: 400 });
      }
      const winId = winParam ? Number.parseInt(winParam, 10) : Number.NaN;
      const managed = Number.isFinite(winId) ? windowsByWebContents.get(winId) : undefined;
      if (!managed) {
        return new Response("Forbidden asset context", { status: 403 });
      }
      if (managed.remoteClient) {
        return await managed.remoteClient.fetchAsset(docPath, relAsset);
      }
      if (isDisconnectedRemote(managed)) {
        return new Response("Remote host disconnected", { status: 503 });
      }

      let resolvedDocPath = path.resolve(docPath);
      if (managed.workspaceRoot) {
        const docCheck = await confinePath(managed.workspaceRoot, docPath, { disallowRoot: true });
        if (!docCheck.ok) {
          return new Response("Forbidden document path", { status: 403 });
        }
        resolvedDocPath = docCheck.value;
      }

      const docDir = path.dirname(resolvedDocPath);
      const confined = await confinePath(docDir, relAsset, { disallowRoot: true });
      if (!confined.ok) {
        return new Response("Forbidden asset path", { status: 403 });
      }
      if (managed.workspaceRoot) {
        const wsAsset = await confinePath(managed.workspaceRoot, confined.value, {
          disallowRoot: true,
        });
        if (!wsAsset.ok) {
          return new Response("Forbidden asset path", { status: 403 });
        }
      }

      const stat = await fs.promises.stat(confined.value);
      if (!stat.isFile()) {
        return new Response("Not found", { status: 404 });
      }
      if (stat.size > MAX_ASSET_BYTES) {
        return new Response("Asset too large", { status: 413 });
      }
      const ext = path.extname(confined.value).toLowerCase();
      const mimeMap: Record<string, string> = {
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
      const headers = {
        "content-type": mimeMap[ext] ?? "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      };
      const data = await fs.promises.readFile(confined.value);
      return new Response(data, { headers });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function registerIpcHandlers(): void {
  const getManaged = (senderId: number): ManagedWindow | undefined =>
    windowsByWebContents.get(senderId);

  const confineLocalRoot = async (
    managed: ManagedWindow | undefined,
    rawRoot: unknown,
  ): Promise<Result<string, AppError>> => {
    const target = String(rawRoot ?? "");
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: target, root: "(unknown window)" });
    }
    if (managed.workspaceRoot) {
      return confinePath(managed.workspaceRoot, target);
    }
    return ok(path.resolve(target));
  };

  // Read synchronously by preload on every (re)load, so a reload after an in-place switch sees the new folder
  ipcMain.on("window:get-context", (ev) => {
    const managed = getManaged(ev.sender.id);
    if (managed) managed.contextRequested = true;
    const runtimeInfo = buildRuntimeInfo();
    ev.returnValue = {
      windowId: ev.sender.id,
      windowKey: managed?.windowKey ?? "empty-default",
      workspaceRoot: managed?.remoteClient?.getWorkspaceRoot() ?? managed?.workspaceRoot ?? null,
      initialFiles: managed?.initialFiles ?? [],
      pendingCreateFiles: managed?.pendingCreateFiles ?? [],
      appVersion: runtimeInfo.appVersion,
      runtimeInfo,
    };
  });

  ipcMain.on("window:flushed", (ev) => getManaged(ev.sender.id)?.onFlushed?.());

  ipcMain.handle("window:dismiss-pending-launch", (ev) => {
    const managed = getManaged(ev.sender.id);
    if (!managed) return;
    managed.skipFlush = true;
    managed.pendingCreateFiles = [];
    if (!managed.browserWindow.isDestroyed()) {
      managed.browserWindow.close();
    }
  });

  ipcMain.handle("workspace:confirm-cli-create", async (ev, rawRequest) => {
    const managed = getManaged(ev.sender.id);
    if (!managed || managed.remoteClient || isDisconnectedRemote(managed)) {
      return err({ _tag: "ValidationError", message: "Window not available for local create" });
    }
    const req = (rawRequest ?? {}) as {
      filePath?: unknown;
      workspaceRoot?: unknown;
      isNewWorkspace?: unknown;
    };
    const rawFilePath = typeof req.filePath === "string" ? req.filePath.trim() : "";
    const rawWorkspaceRoot = typeof req.workspaceRoot === "string" ? req.workspaceRoot.trim() : "";
    const isNewWorkspace = req.isNewWorkspace === true;
    if (!rawFilePath || !rawWorkspaceRoot) {
      return err({
        _tag: "ValidationError",
        message: "Missing filePath or workspaceRoot for CLI file creation",
      });
    }

    const initialCanonicalRoot = canonicalizePath(rawWorkspaceRoot);
    const initialCanonicalTarget = canonicalizePath(rawFilePath);
    if (managed.workspaceRoot) {
      if (!samePathKey(managed.workspaceRoot, initialCanonicalRoot)) {
        return err({
          _tag: "PathEscapeError",
          path: initialCanonicalTarget,
          root: managed.workspaceRoot,
        });
      }
    } else {
      const allowed = (managed.pendingCreateFiles ?? []).some(
        (entry) =>
          samePathKey(canonicalizePath(entry.filePath), initialCanonicalTarget) &&
          samePathKey(canonicalizePath(entry.workspaceRoot), initialCanonicalRoot),
      );
      if (!allowed) {
        return err({
          _tag: "PathEscapeError",
          path: initialCanonicalTarget,
          root: initialCanonicalRoot,
        });
      }
    }

    if (!isPathWithinWorkspace(initialCanonicalTarget, initialCanonicalRoot)) {
      return err({
        _tag: "PathEscapeError",
        path: initialCanonicalTarget,
        root: initialCanonicalRoot,
      });
    }

    let canonicalRoot = initialCanonicalRoot;
    if (isNewWorkspace) {
      try {
        await fs.promises.mkdir(canonicalRoot, { recursive: true });
      } catch (cause) {
        return err({ _tag: "IoError", path: canonicalRoot, cause: String(cause) });
      }
      canonicalRoot = canonicalizePath(canonicalRoot);
    } else if (!(await isDirectory(canonicalRoot))) {
      return err({ _tag: "NotFoundError", path: canonicalRoot });
    }

    const created = await createFileExclusive(initialCanonicalTarget, "", canonicalRoot);
    let createdPath: string;
    if (created.ok) {
      createdPath = created.value.filePath;
      managed.watcher.markOwnWrite(createdPath);
    } else if (created.error._tag === "ConflictError") {
      const confined = await confinePath(canonicalRoot, initialCanonicalTarget, {
        disallowRoot: true,
      });
      if (!confined.ok) return confined;
      if (await isDirectory(confined.value)) {
        return err({
          _tag: "ValidationError",
          message: `Path is a directory: ${confined.value}`,
        });
      }
      createdPath = confined.value;
    } else {
      return created;
    }

    if (!managed.workspaceRoot) {
      managed.workspaceRoot = canonicalRoot;
      managed.windowKey = windowKeyFor(canonicalRoot);
      const existingOwner = windowsByWorkspace.get(canonicalRoot);
      if (!existingOwner || existingOwner.browserWindow.isDestroyed()) {
        windowsByWorkspace.set(canonicalRoot, managed);
      }
      managed.watcher.watchRoot(canonicalRoot);
      await rememberWorkspaceAndCache(canonicalRoot);
      managed.browserWindow.setTitle(`Inkshine — ${path.basename(canonicalRoot) || canonicalRoot}`);
    }

    if (managed.pendingCreateFiles) {
      const createdKey = canonicalizePath(createdPath);
      managed.pendingCreateFiles = managed.pendingCreateFiles.filter(
        (entry) => !samePathKey(canonicalizePath(entry.filePath), createdKey),
      );
    }

    return ok({
      filePath: createdPath,
      workspaceRoot: managed.workspaceRoot,
      windowKey: managed.windowKey,
    });
  });

  ipcMain.handle("workspace:get-root", (ev) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.getRoot");
    }
    if (isDisconnectedRemote(managed)) return null;
    return managed?.workspaceRoot ?? null;
  });

  ipcMain.handle("workspace:list-tree", async (ev, rootPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.listTree", { rootPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return confined;
    return listWorkspaceTree(confined.value);
  });

  ipcMain.handle("workspace:list-all-files", async (ev, rootPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.listAllFiles", { rootPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return confined;
    return listAllWorkspaceFiles(confined.value);
  });

  ipcMain.handle("workspace:read-file", (ev, filePath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.readFile", { filePath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: String(filePath), root: "(unknown window)" });
    }
    return readFileSnapshot(String(filePath), managed.workspaceRoot);
  });

  ipcMain.handle("workspace:stat-file", (ev, filePath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.statFile", { filePath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: String(filePath), root: "(unknown window)" });
    }
    return statWorkspaceFile(String(filePath), managed.workspaceRoot);
  });

  ipcMain.handle("workspace:write-file", (ev, filePath, content, expectedHash) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.writeFile", {
        filePath,
        content,
        expectedHash,
      });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: String(filePath), root: "(unknown window)" });
    }
    return writeFileAtomic(
      String(filePath),
      String(content),
      (expectedHash as ContentHash | null) ?? null,
      {
        rootDir: managed.workspaceRoot,
        onOwnWrite: (abs) => managed.watcher.markOwnWrite(abs),
      },
    );
  });

  ipcMain.handle("workspace:create-file", (ev, filePath, initialContent) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.createFile", { filePath, initialContent });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: String(filePath), root: "(unknown window)" });
    }
    return createFileExclusive(
      String(filePath),
      typeof initialContent === "string" ? initialContent : "",
      managed.workspaceRoot,
    );
  });

  ipcMain.handle("workspace:rename-path", (ev, oldPath, newPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.renamePath", { oldPath, newPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: String(oldPath), root: "(unknown window)" });
    }
    return renameConfinedPath(String(oldPath), String(newPath), managed.workspaceRoot);
  });

  ipcMain.handle("workspace:trash-path", (ev, targetPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.trashPath", { targetPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    if (!managed) {
      return err({ _tag: "PathEscapeError", path: String(targetPath), root: "(unknown window)" });
    }
    const trashDir = path.join(dirs.data, "trash");
    return movePathToCentralTrash(String(targetPath), trashDir, managed.workspaceRoot);
  });

  ipcMain.handle("workspace:search", async (ev, rootPath, query, options) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.search", { rootPath, query, options });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return confined;
    return searchInWorkspace(
      confined.value,
      String(query),
      (options as { caseSensitive?: boolean; maxResults?: number }) ?? {},
    );
  });

  ipcMain.handle("workspace:list-backlinks", async (ev, rootPath, filePath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.listBacklinks", { rootPath, filePath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return confined;
    return linkIndex.backlinks(confined.value, String(filePath));
  });

  ipcMain.handle("workspace:list-subdirectories", (ev, dirPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspace.listSubdirectories", { dirPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    return err({
      _tag: "UnsupportedError",
      message: "Local folder browsing uses the native OS folder dialog.",
    });
  });

  ipcMain.handle("settings:load", async () => {
    const res = await settingsStore.loadSettings();
    if (res.ok) currentSettingsCache = res.value;
    return res;
  });

  ipcMain.handle("settings:save", async (_ev, next) => {
    const res = await settingsStore.saveSettings(next as EditorSettings);
    if (res.ok) {
      currentSettingsCache = res.value;
      syncDesktopRemoteHostShim(Boolean(res.value.remoteHostEnabled));
    }
    return res;
  });

  ipcMain.handle("settings:load-window-session", (_ev, windowKey) =>
    settingsStore.loadWindowSession(String(windowKey)),
  );

  ipcMain.handle("settings:save-window-session", (_ev, session) =>
    settingsStore.saveWindowSession(session as HotExitWindow),
  );

  ipcMain.handle("theme:get-active", async () => {
    if (!currentSettingsCache) {
      const loaded = await settingsStore.loadSettings();
      if (loaded.ok) currentSettingsCache = loaded.value;
    }
    return loadActiveThemePalette(
      currentSettingsCache?.theme ?? "omarchy",
      os.homedir(),
      electron.nativeTheme?.shouldUseDarkColors ?? true,
    );
  });

  ipcMain.handle("window:minimize", (ev) => {
    getManaged(ev.sender.id)?.browserWindow.minimize();
  });

  ipcMain.handle("window:toggle-maximize", (ev) => {
    const win = getManaged(ev.sender.id)?.browserWindow;
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.handle("window:close", (ev) => {
    getManaged(ev.sender.id)?.browserWindow.close();
  });

  ipcMain.handle("window:open-folder-dialog", async (ev) => {
    const win = getManaged(ev.sender.id)?.browserWindow;
    const res = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle("workspaces:list", async (ev) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspaces.list", {});
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const res = await settingsStore.loadKnownWorkspaces();
    if (!res.ok) return res;
    return ok(
      await Promise.all(res.value.map(async (w) => ({ ...w, exists: await isDirectory(w.path) }))),
    );
  });

  ipcMain.handle("workspaces:forget", (ev, folderPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("workspaces.forget", { folderPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    return forgetWorkspaceAndCache(String(folderPath));
  });

  ipcMain.handle("workspaces:open", async (ev, folderPath, newWindow) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      const opened = await managed.remoteClient.invokeRpc<{
        ok: boolean;
        value?: { windowKey: string; workspaceRoot: string };
        error?: unknown;
      }>("workspaces.open", { folderPath: String(folderPath) });
      if (opened?.ok && opened.value) {
        managed.workspaceRoot = opened.value.workspaceRoot;
        managed.windowKey = `remote-${opened.value.windowKey}`;
        managed.initialFiles = [];
        if (managed.connectionMode === "ssh" && opened.value.workspaceRoot.trim()) {
          if (managed.sshProfileId) {
            sshStore.updateProfileLastWorkspace(managed.sshProfileId, opened.value.workspaceRoot);
          }
          if (managed.lastSshConnectRequest) {
            managed.lastSshConnectRequest = {
              ...managed.lastSshConnectRequest,
              workspace: opened.value.workspaceRoot,
            };
          }
        }
        managed.browserWindow.setTitle(
          `Inkshine — ${remotePathBasename(opened.value.workspaceRoot)} (${managed.connectionMode.toUpperCase()})`,
        );
      }
      return opened;
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);

    const root = canonicalizePath(String(folderPath));
    if (!(await isDirectory(root))) return err({ _tag: "NotFoundError", path: root });
    // New window, or a folder already open somewhere (this window included): createEditorWindow focuses it
    if (newWindow || !managed || windowsByWorkspace.has(root)) {
      createEditorWindow(root, []);
      return ok(null);
    }
    if (managed.workspaceRoot && windowsByWorkspace.get(managed.workspaceRoot) === managed) {
      windowsByWorkspace.delete(managed.workspaceRoot);
    }
    managed.watcher.close();
    managed.watcher.watchRoot(root);
    managed.workspaceRoot = root;
    managed.windowKey = windowKeyFor(root);
    managed.initialFiles = [];
    windowsByWorkspace.set(root, managed);
    managed.browserWindow.setTitle(`Inkshine — ${path.basename(root)}`);
    await rememberWorkspaceAndCache(root);
    return ok({ windowKey: managed.windowKey, workspaceRoot: root });
  });

  ipcMain.handle("window:open-file-dialog", async (ev) => {
    const win = getManaged(ev.sender.id)?.browserWindow;
    const res = await dialog.showOpenDialog(win, { properties: ["openFile"] });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle("window:open-external-url", (_ev, rawUrl) => openSafeExternalUrl(String(rawUrl)));

  ipcMain.handle("git:is-repo", async (ev, rootPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("git.isRepo", { rootPath });
    }
    if (isDisconnectedRemote(managed)) return false;
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return false;
    return gitDiffAdapter.isGitRepo(confined.value);
  });

  ipcMain.handle("git:working-tree-stats", async (ev, rootPath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("git.workingTreeStats", { rootPath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return confined;
    return gitDiffAdapter.getWorkingTreeStats(confined.value);
  });

  ipcMain.handle("git:file-diff-pair", async (ev, rootPath, filePath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("git.fileDiffPair", { rootPath, filePath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, rootPath);
    if (!confined.ok) return confined;
    return gitDiffAdapter.getFileDiffPair(confined.value, String(filePath));
  });

  ipcMain.handle("review:list", async (ev, projectRoot) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("review.list", { projectRoot });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, projectRoot);
    if (!confined.ok) return confined;
    return reviewStore.listComments(confined.value);
  });

  ipcMain.handle("review:add", async (ev, projectRoot, input) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("review.add", { projectRoot, input });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, projectRoot);
    if (!confined.ok) return confined;
    return reviewStore.addComment(
      confined.value,
      input as Omit<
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
  });

  ipcMain.handle("review:set-status", async (ev, projectRoot, commentId, status) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("review.setStatus", {
        projectRoot,
        commentId,
        status,
      });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, projectRoot);
    if (!confined.ok) return confined;
    return reviewStore.setStatus(
      confined.value,
      String(commentId),
      status === "resolved" ? "resolved" : "open",
    );
  });

  ipcMain.handle("review:delete", async (ev, projectRoot, commentId) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("review.delete", { projectRoot, commentId });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, projectRoot);
    if (!confined.ok) return confined;
    return reviewStore.deleteComment(confined.value, String(commentId));
  });

  ipcMain.handle("review:export-prompt", async (ev, projectRoot, filePath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("review.exportPrompt", { projectRoot, filePath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, projectRoot);
    if (!confined.ok) return confined;
    return reviewStore.exportPrompt(
      confined.value,
      typeof filePath === "string" ? filePath : undefined,
    );
  });

  ipcMain.handle("review:export-file", async (ev, projectRoot, filePath) => {
    const managed = getManaged(ev.sender.id);
    if (managed?.remoteClient) {
      return managed.remoteClient.invokeRpc("review.exportFile", { projectRoot, filePath });
    }
    if (isDisconnectedRemote(managed)) return disconnectedRemoteError(managed);
    const confined = await confineLocalRoot(managed, projectRoot);
    if (!confined.ok) return confined;
    return reviewStore.exportReviewFile(
      confined.value,
      typeof filePath === "string" ? filePath : undefined,
    );
  });

  ipcMain.handle("connection:get-state", (ev) =>
    buildWindowConnectionState(getManaged(ev.sender.id)),
  );

  ipcMain.handle("connection:get-shim-path", () =>
    resolveRemoteHostShimPath({
      platform: process.platform,
      homeDir: os.homedir(),
      dirs,
      env: process.env,
    }),
  );

  ipcMain.handle("connection:use-local", (ev) => {
    const managed = getManaged(ev.sender.id);
    if (!managed) return ok(buildWindowConnectionState(undefined));
    const wasRemote = managed.remoteClient !== null || managed.connectionMode !== "local";
    managed.remoteClient?.close();
    managed.remoteClient = null;
    managed.connectionMode = "local";
    managed.connectionStatus = "connected";
    managed.connectionDetail = undefined;
    managed.sshTarget = undefined;
    managed.sshProfileId = undefined;
    managed.lastSshConnectRequest = undefined;
    managed.lastSshUsedPassword = undefined;
    managed.sshDisconnectReason = "intentional";
    managed.remoteUrl = undefined;
    if (wasRemote) {
      managed.workspaceRoot = null;
      managed.windowKey = windowKeyFor(null);
      managed.browserWindow.setTitle("Inkshine");
    }
    const state = buildWindowConnectionState(managed);
    emitWindowConnectionState(managed);
    return ok(state);
  });

  ipcMain.handle("connection:connect-remote", async (ev, rawUrl, rawToken) => {
    const managed = getManaged(ev.sender.id);
    if (!managed) return err({ _tag: "ValidationError", message: "Window not found" });
    const normalized = normalizeRemoteHttpUrl(String(rawUrl ?? ""));
    if (!normalized) {
      return err({
        _tag: "ValidationError",
        message: "Invalid host URL (expected http:// or https://)",
      });
    }
    const token = String(rawToken ?? "").trim();
    if (!token) {
      return err({ _tag: "ValidationError", message: "Bearer token is required" });
    }

    managed.remoteClient?.close();
    managed.remoteClient = null;
    managed.connectionMode = "remote";
    managed.connectionStatus = "connecting";
    managed.connectionDetail = undefined;
    managed.sshDisconnectReason = "intentional";
    managed.lastSshConnectRequest = undefined;
    managed.lastSshUsedPassword = undefined;
    managed.sshProfileId = undefined;
    managed.remoteUrl = normalized;
    emitWindowConnectionState(managed);

    const candidate = new HttpHostClient({
      url: normalized,
      token,
      onExternalEvent: (event) => {
        if (!managed.browserWindow.isDestroyed() && managed.remoteClient === candidate) {
          managed.browserWindow.webContents.send("workspace:external-event", event);
        }
      },
      onConnectionLost: (reason) => {
        if (managed.remoteClient !== candidate) return;
        managed.connectionStatus = "error";
        managed.connectionDetail = reason;
        emitWindowConnectionState(managed);
      },
    });

    const probe = await candidate.invokeRpc<Record<string, unknown> | null>(
      "context.getInitial",
      {},
    );
    if (
      probe &&
      typeof probe === "object" &&
      !((probe as { ok?: boolean }).ok === false && "error" in probe)
    ) {
      if (managed.workspaceRoot && windowsByWorkspace.get(managed.workspaceRoot) === managed) {
        windowsByWorkspace.delete(managed.workspaceRoot);
      }
      managed.watcher.close();
      managed.remoteClient = candidate;
      managed.workspaceRoot = candidate.getWorkspaceRoot();
      managed.windowKey = `remote-${windowKeyFor(managed.workspaceRoot)}`;
      candidate.startEventStream();
      managed.connectionStatus = "connected";
      managed.connectionDetail = undefined;
      managed.browserWindow.setTitle(
        managed.workspaceRoot
          ? `Inkshine — ${remotePathBasename(managed.workspaceRoot)} (Remote)`
          : "Inkshine (Remote)",
      );
      const state = buildWindowConnectionState(managed);
      emitWindowConnectionState(managed);
      return ok(state);
    }

    candidate.close();
    const errCause = (probe as { error?: { cause?: string; _tag?: string } })?.error;
    const errMsg = errCause?.cause || errCause?._tag || "Could not reach remote host";
    managed.connectionStatus = "error";
    managed.connectionDetail = errMsg;
    emitWindowConnectionState(managed);
    return err({ _tag: "IoError", path: normalized, cause: errMsg });
  });

  ipcMain.handle("connection:list-ssh-profiles", () => ok(sshStore.listProfiles()));

  ipcMain.handle("connection:save-ssh-profile", (_ev, profile) => {
    const p = profile as Omit<SshHostProfile, "id"> & { id?: string };
    if (!p?.host?.trim()) {
      return err({ _tag: "ValidationError", message: "SSH host is required" });
    }
    return ok(sshStore.saveProfile(p));
  });

  ipcMain.handle("connection:delete-ssh-profile", (_ev, profileId) => {
    sshStore.deleteProfile(String(profileId ?? ""));
    return ok(undefined);
  });

  ipcMain.handle("connection:list-ssh-keys", () => ok(sshStore.listKeys()));

  ipcMain.handle("connection:import-ssh-key", async (ev) => {
    const win = getManaged(ev.sender.id)?.browserWindow;
    const defaultSshDir = path.join(os.homedir(), ".ssh");
    const res = await dialog.showOpenDialog(win, {
      ...(fs.existsSync(defaultSshDir) ? { defaultPath: defaultSshDir } : {}),
      properties: ["openFile", "showHiddenFiles"],
    });
    if (res.canceled || !res.filePaths[0]) return ok(null);
    try {
      return ok(sshStore.importKeyFromPath(res.filePaths[0]));
    } catch (cause) {
      return err({
        _tag: "ValidationError",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  });

  ipcMain.handle("connection:delete-ssh-key", (_ev, keyId) => {
    sshStore.deleteKey(String(keyId ?? ""));
    return ok(undefined);
  });

  ipcMain.handle("connection:import-ssh-config", async (ev) => {
    const win = getManaged(ev.sender.id)?.browserWindow;
    const defaultConfig = path.join(os.homedir(), ".ssh", "config");
    const defaultSshDir = path.join(os.homedir(), ".ssh");
    const res = await dialog.showOpenDialog(win, {
      ...(fs.existsSync(defaultConfig)
        ? { defaultPath: defaultConfig }
        : fs.existsSync(defaultSshDir)
          ? { defaultPath: defaultSshDir }
          : {}),
      properties: ["openFile", "showHiddenFiles"],
    });
    if (res.canceled || !res.filePaths[0]) return ok(sshStore.listProfiles());
    try {
      return ok(sshStore.importSshConfigFile(res.filePaths[0]));
    } catch (cause) {
      return err({
        _tag: "IoError",
        path: res.filePaths[0],
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    }
  });

  ipcMain.handle("connection:forget-ssh-known-host", (_ev, host, port) => {
    const cleanHost = String(host ?? "").trim();
    const numPort = Number(port) || 22;
    if (cleanHost) sshStore.forgetKnownHost(cleanHost, numPort);
    return ok(undefined);
  });

  async function connectWindowSsh(
    managed: ManagedWindow,
    rawRequest: unknown,
    options?: { readonly isReconnect?: boolean },
  ) {
    const req = (rawRequest ?? {}) as SshConnectRequest;
    const existingProfile = req.profileId ? sshStore.findProfile(req.profileId) : null;
    const explicitWorkspace = req.workspace?.trim() || undefined;
    const effectiveWorkspace = resolveSshConnectWorkspace(explicitWorkspace, existingProfile);
    const mergedReq: SshConnectRequest = {
      ...req,
      host: req.host?.trim() || existingProfile?.host || "",
      port: req.port ?? existingProfile?.port ?? 22,
      username: req.username?.trim() || existingProfile?.username,
      keyId: req.keyId ?? existingProfile?.keyId,
      proxyJump: req.proxyJump?.trim() || existingProfile?.proxyJump,
      workspace: effectiveWorkspace,
      remotePlatform: req.remotePlatform ?? existingProfile?.remotePlatform ?? "auto",
    };

    const displayTarget = `${mergedReq.username ? `${mergedReq.username}@` : ""}${mergedReq.host}${mergedReq.port && mergedReq.port !== 22 && !mergedReq.host.includes(":") ? `:${mergedReq.port}` : ""}`;
    const prevClient = managed.remoteClient;
    managed.remoteClient = null;
    prevClient?.close();
    managed.connectionMode = "ssh";
    managed.connectionStatus = "connecting";
    managed.connectionDetail = `Connecting via SSH to ${displayTarget}…`;
    managed.sshTarget = displayTarget;
    if (mergedReq.host.trim()) {
      managed.lastSshConnectRequest = sanitizeSshRequest(mergedReq);
    }
    if (mergedReq.profileId) {
      managed.sshProfileId = mergedReq.profileId;
    }
    if (!options?.isReconnect) {
      managed.sshDisconnectReason = undefined;
    }
    emitWindowConnectionState(managed);

    let outcomeClientRef: HttpHostClient | null = null;
    const outcome = await sshController.openSshHostClient({
      request: mergedReq,
      onExternalEvent: (event) => {
        if (
          !managed.browserWindow.isDestroyed() &&
          outcomeClientRef &&
          managed.remoteClient === outcomeClientRef
        ) {
          managed.browserWindow.webContents.send("workspace:external-event", event);
        }
      },
      onConnectionLost: (reason) => {
        if (!outcomeClientRef || managed.remoteClient !== outcomeClientRef) return;
        const lostClient = managed.remoteClient;
        managed.remoteClient = null;
        lostClient.close();
        managed.connectionStatus = "disconnected";
        managed.sshDisconnectReason = "connection-lost";
        managed.connectionDetail = reason || "SSH connection lost. Reconnect to continue editing.";
        managed.sshReconnectTrigger += 1;
        emitWindowConnectionState(managed);
      },
    });
    outcomeClientRef = outcome.client;

    const resolvedTarget = outcome.effectiveHost
      ? `${outcome.effectiveUsername ? `${outcome.effectiveUsername}@` : ""}${outcome.effectiveHost}${outcome.effectivePort !== 22 ? `:${outcome.effectivePort}` : ""}`
      : displayTarget;

    if (outcome.client) {
      const connectedRoot =
        outcome.client.getWorkspaceRoot()?.trim() ||
        mergedReq.workspace?.trim() ||
        (options?.isReconnect ? managed.workspaceRoot : null) ||
        null;
      let savedProfileId = mergedReq.profileId;
      if (mergedReq.saveProfile || existingProfile) {
        const profileWorkspace =
          options?.isReconnect || (!req.saveProfile && existingProfile)
            ? existingProfile?.workspace
            : explicitWorkspace;
        const saved = sshStore.saveProfile({
          ...(existingProfile?.id || mergedReq.profileId
            ? { id: existingProfile?.id ?? mergedReq.profileId }
            : {}),
          name: mergedReq.name?.trim() || existingProfile?.name || outcome.effectiveHost,
          host: outcome.effectiveHost,
          port: outcome.effectivePort,
          username: outcome.effectiveUsername,
          keyId: mergedReq.keyId,
          identityFileHint: existingProfile?.identityFileHint,
          proxyJump: mergedReq.proxyJump,
          workspace: profileWorkspace,
          lastWorkspace: connectedRoot ?? existingProfile?.lastWorkspace,
          remotePlatform: mergedReq.remotePlatform ?? "auto",
          lastConnectedAt: Date.now(),
        });
        savedProfileId = saved.id;
      }

      if (managed.workspaceRoot && windowsByWorkspace.get(managed.workspaceRoot) === managed) {
        windowsByWorkspace.delete(managed.workspaceRoot);
      }
      managed.watcher.close();
      managed.remoteClient = outcome.client;
      managed.workspaceRoot = connectedRoot;
      managed.windowKey = `ssh-${windowKeyFor(managed.workspaceRoot)}`;
      managed.sshTarget = resolvedTarget;
      managed.sshProfileId = savedProfileId;
      managed.lastSshConnectRequest = sanitizeSshRequest({
        ...mergedReq,
        profileId: savedProfileId,
        host: outcome.effectiveHost || mergedReq.host,
        port: outcome.effectivePort || mergedReq.port,
        username: outcome.effectiveUsername || mergedReq.username,
        workspace: connectedRoot ?? mergedReq.workspace,
      });
      managed.lastSshUsedPassword = Boolean(mergedReq.password && !mergedReq.keyId);
      managed.sshDisconnectReason = undefined;
      managed.connectionStatus = "connected";
      managed.connectionDetail = undefined;
      managed.browserWindow.setTitle(
        managed.workspaceRoot
          ? `Inkshine — ${remotePathBasename(managed.workspaceRoot)} (SSH)`
          : `Inkshine — ${resolvedTarget} (SSH)`,
      );

      const state = buildWindowConnectionState(managed);
      emitWindowConnectionState(managed);
      return ok({
        state,
        connected: true,
        ...(savedProfileId ? { profileId: savedProfileId } : {}),
      });
    }

    managed.sshTarget = resolvedTarget;
    managed.connectionStatus =
      outcome.hostKeyChallenge && !outcome.hostKeyChallenge.mismatch ? "disconnected" : "error";
    managed.connectionDetail = outcome.errorMessage;
    const state = buildWindowConnectionState(managed);
    emitWindowConnectionState(managed);
    return ok({
      state,
      connected: false,
      ...(outcome.hostKeyChallenge ? { hostKeyChallenge: outcome.hostKeyChallenge } : {}),
      ...(outcome.passphraseRequired ? { passphraseRequired: true } : {}),
      ...(outcome.remoteHostDisabled ? { remoteHostDisabled: true } : {}),
      ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
    });
  }

  ipcMain.handle("connection:connect-ssh", async (ev, rawRequest) => {
    const managed = getManaged(ev.sender.id);
    if (!managed) return err({ _tag: "ValidationError", message: "Window not found" });
    return connectWindowSsh(managed, rawRequest);
  });

  ipcMain.handle("connection:reconnect-ssh", async (ev, rawRequest) => {
    const managed = getManaged(ev.sender.id);
    if (!managed) return err({ _tag: "ValidationError", message: "Window not found" });
    if (managed.sshReconnectInFlight) {
      return ok({
        state: buildWindowConnectionState(managed),
        connected: false,
        errorMessage: "SSH reconnect already in progress.",
      });
    }
    const base = resolveDesktopReconnectRequest(managed);
    if (!base) {
      return ok({
        state: buildWindowConnectionState(managed),
        connected: false,
        errorMessage: "No saved SSH session available to reconnect.",
      });
    }
    managed.sshReconnectInFlight = true;
    try {
      const incoming = (rawRequest ?? {}) as SshReconnectRequest;
      const merged: SshConnectRequest = {
        ...base,
        ...(managed.workspaceRoot ? { workspace: managed.workspaceRoot } : {}),
        saveProfile: false,
        ...(incoming.passphrase ? { passphrase: incoming.passphrase } : {}),
        ...(incoming.password ? { password: incoming.password } : {}),
        ...(incoming.trustFingerprint ? { trustFingerprint: incoming.trustFingerprint } : {}),
      };
      return await connectWindowSsh(managed, merged, { isReconnect: true });
    } finally {
      managed.sshReconnectInFlight = false;
    }
  });

  ipcMain.handle("connection:disconnect-ssh", (ev) => {
    const managed = getManaged(ev.sender.id);
    if (!managed) return ok(buildWindowConnectionState(undefined));
    managed.remoteClient?.close();
    managed.remoteClient = null;
    managed.connectionMode = "ssh";
    managed.connectionStatus = "disconnected";
    managed.sshDisconnectReason = "intentional";
    managed.lastSshConnectRequest = undefined;
    managed.lastSshUsedPassword = undefined;
    managed.sshProfileId = undefined;
    managed.connectionDetail = undefined;
    managed.workspaceRoot = null;
    managed.windowKey = windowKeyFor(null);
    managed.browserWindow.setTitle("Inkshine");
    const state = buildWindowConnectionState(managed);
    emitWindowConnectionState(managed);
    return ok(state);
  });
}

let appReady = false;
const pendingOpenFiles: string[] = [];

app.on("open-file", (event, rawPath) => {
  (event as { preventDefault?: () => void } | undefined)?.preventDefault?.();
  const target = String(rawPath);
  if (!target) return;
  if (appReady) {
    handleOpenRequest({ type: "open", cwd: process.cwd(), targets: [target] });
  } else {
    pendingOpenFiles.push(target);
  }
});

let hasSingleInstanceLock = true;
if (packagedBundle && app.requestSingleInstanceLock) {
  hasSingleInstanceLock = app.requestSingleInstanceLock();
  if (!hasSingleInstanceLock) {
    app.quit();
  } else {
    app.on("second-instance", (_ev, argv, workingDirectory) => {
      const cwd =
        typeof workingDirectory === "string" && workingDirectory ? workingDirectory : process.cwd();
      const msg = parseElectronLaunchArgs(Array.isArray(argv) ? argv.map(String) : [], true, cwd);
      handleOpenRequest(msg);
    });
  }
}

function configureApplicationMenu(): void {
  // Remove Electron's default menu on Linux/Windows so Ctrl+W closes the active tab instead of the window.
  // On macOS, keep a minimal menu without `role: "close"` so Cmd+W also closes the active tab.
  if (process.platform !== "darwin") {
    Menu?.setApplicationMenu(null);
    return;
  }
  if (!Menu?.buildFromTemplate) return;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Inkshine",
        submenu: [
          {
            label: "About Inkshine",
            click: () => {
              const target = [...windowsByWebContents.values()].find(
                (win) => !win.browserWindow.isDestroyed(),
              );
              if (target) {
                target.browserWindow.show();
                target.browserWindow.focus();
                target.browserWindow.webContents.send("window:open-about");
              }
            },
          },
          { type: "separator" },
          {
            label: "Settings…",
            accelerator: "CmdOrCtrl+,",
            click: () => {
              const target = [...windowsByWebContents.values()].find(
                (win) => !win.browserWindow.isDestroyed(),
              );
              if (target) {
                target.browserWindow.show();
                target.browserWindow.focus();
                target.browserWindow.webContents.send("window:open-settings");
              }
            },
          },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "View",
        submenu: [{ role: "togglefullscreen" }],
      },
      {
        label: "Window",
        submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "front" }],
      },
    ]),
  );
}

if (hasSingleInstanceLock) {
  void app.whenReady().then(async () => {
    configureApplicationMenu();
    registerAssetProtocol();
    registerIpcHandlers();

    const initialSettings = await settingsStore.loadSettings();
    if (initialSettings.ok) {
      currentSettingsCache = initialSettings.value;
      syncDesktopRemoteHostShim(Boolean(initialSettings.value.remoteHostEnabled));
    }

    await loadKnownWorkspaceRootsCache();
    appReady = true;

    if (packagedBundle) {
      try {
        const runtimeInfo = buildRuntimeInfo();
        syncDesktopIntegration({
          isPackaged: true,
          appVersion: runtimeInfo.appVersion,
          runtimeInfo,
          dirs,
          assetsDir: path.resolve(__dirname, "..", "assets"),
          execPath: process.execPath,
          platform: process.platform,
          homeDir: os.homedir(),
          env: process.env,
        });
      } catch {
        // Non-fatal if XDG bin/applications directory is read-only or unavailable.
      }
    }

    const socketPath = getControlSocketPath();
    let controlServer: import("node:net").Server | null = null;
    try {
      controlServer = await startControlServer(socketPath, handleOpenRequest);
    } catch {
      // Non-fatal if socket cannot bind in restricted environment
    }

    stopThemeWatch = watchOmarchyTheme((palette) => {
      if ((currentSettingsCache?.theme ?? "omarchy") !== "omarchy") return;
      for (const managed of windowsByWebContents.values()) {
        if (!managed.browserWindow.isDestroyed()) {
          managed.browserWindow.webContents.send("theme:palette-changed", palette);
        }
      }
    });

    electron.nativeTheme?.on?.("updated", () => {
      if (currentSettingsCache?.theme !== "system") return;
      const palette = loadActiveThemePalette(
        "system",
        os.homedir(),
        electron.nativeTheme?.shouldUseDarkColors ?? true,
      );
      for (const managed of windowsByWebContents.values()) {
        if (!managed.browserWindow.isDestroyed()) {
          managed.browserWindow.webContents.send("theme:palette-changed", palette);
        }
      }
    });

    const initialMsg = parseElectronLaunchArgs(process.argv, packagedBundle, process.cwd());
    const combinedTargets =
      pendingOpenFiles.length > 0
        ? [...initialMsg.targets, ...pendingOpenFiles.splice(0)]
        : initialMsg.targets;
    if (combinedTargets.length > 0) {
      handleOpenRequest({ type: "open", cwd: initialMsg.cwd, targets: combinedTargets });
    } else {
      // Reopen only the single most recent window the user did not close
      const hotExit = await settingsStore.loadHotExitState();
      const toRestore = hotExit.ok ? selectWindowsToRestore(hotExit.value) : [];
      if (toRestore.length > 0) {
        for (const win of toRestore) {
          createEditorWindow(win.workspaceRoot, []);
        }
      } else {
        createEditorWindow(null, []);
      }
    }

    app.on("activate", () => {
      if (windowsByWebContents.size === 0) {
        createEditorWindow(null, []);
      }
    });

    app.on("before-quit", () => {
      quitting = true;
    });

    app.on("will-quit", () => {
      stopThemeWatch?.();
      controlServer?.close();
      if (process.platform !== "win32" && fs.existsSync(socketPath)) {
        try {
          fs.unlinkSync(socketPath);
        } catch {
          // Ignore cleanup failure
        }
      }
    });

    app.on("window-all-closed", () => {
      app.quit();
    });
  });
}
