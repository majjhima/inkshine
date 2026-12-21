import {
  type AppError,
  type ContentHash,
  type EditorSettings,
  type ExternalFileEvent,
  type HostConnectionState,
  type HotExitWindow,
  type InkshineHostBridge,
  type Result,
  type SshAgentStatus,
  type SshConnectRequest,
  type SshConnectResult,
  type SshHostProfile,
  type SshKeyInfo,
  type SshReconnectRequest,
  type ThemePalette,
  err,
} from "@inkshine/contracts";

export interface AndroidNativeBridge {
  getInitialContextJson(): string;
  invoke(requestId: string, method: string, paramsJson: string): void;
}

export interface AndroidSafeAreaInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

interface AndroidInitialContextPayload {
  readonly windowKey?: string;
  readonly workspaceRoot?: string | null;
  readonly initialFiles?: readonly string[];
  readonly appVersion?: string;
  readonly safeAreaInsets?: AndroidSafeAreaInsets;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

type AndroidWindowGlobals = Window & {
  __inkshineAndroidNative?: AndroidNativeBridge;
  __inkshineAndroidCallback?: (requestId: string, ok: boolean, payloadJson: string) => void;
  __inkshineAndroidEvent?: (channel: string, payloadJson: string) => void;
  __inkshineAndroidHandleBack?: () => boolean;
};

function applySafeAreaInsets(insets: AndroidSafeAreaInsets): void {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  style.setProperty("--ink-safe-top", `${Math.max(0, insets.top)}px`);
  style.setProperty("--ink-safe-bottom", `${Math.max(0, insets.bottom)}px`);
  style.setProperty("--ink-safe-left", `${Math.max(0, insets.left)}px`);
  style.setProperty("--ink-safe-right", `${Math.max(0, insets.right)}px`);
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createAndroidHostBridge(
  native: AndroidNativeBridge,
  targetWindow: AndroidWindowGlobals = window as AndroidWindowGlobals,
): InkshineHostBridge {
  let nextReqId = 1;
  const pending = new Map<string, PendingRequest>();

  const externalListeners = new Set<(event: ExternalFileEvent) => void>();
  const themeListeners = new Set<(palette: ThemePalette) => void>();
  const openPathsListeners = new Set<(paths: readonly string[]) => void>();
  const flushListeners = new Set<() => Promise<void>>();
  const connectionListeners = new Set<(state: HostConnectionState) => void>();
  const backHandlers: Array<() => boolean> = [];

  const rawInitial = parseJsonSafe<AndroidInitialContextPayload>(
    native.getInitialContextJson(),
    {},
  );
  if (rawInitial.safeAreaInsets) {
    applySafeAreaInsets(rawInitial.safeAreaInsets);
  }

  targetWindow.__inkshineAndroidCallback = (requestId, isOk, payloadJson) => {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    let parsed: unknown = null;
    try {
      parsed = payloadJson ? JSON.parse(payloadJson) : null;
    } catch {
      parsed = payloadJson;
    }
    if (isOk) {
      entry.resolve(parsed);
    } else {
      entry.reject(new Error(typeof parsed === "string" ? parsed : JSON.stringify(parsed)));
    }
  };

  targetWindow.__inkshineAndroidEvent = (channel, payloadJson) => {
    const payload = parseJsonSafe<unknown>(payloadJson, null);
    switch (channel) {
      case "external-file":
        if (payload && typeof payload === "object") {
          for (const listener of externalListeners) listener(payload as ExternalFileEvent);
        }
        break;
      case "theme-changed":
        if (payload && typeof payload === "object") {
          for (const listener of themeListeners) listener(payload as ThemePalette);
        }
        break;
      case "open-paths":
        if (Array.isArray(payload)) {
          for (const listener of openPathsListeners) listener(payload as readonly string[]);
        }
        break;
      case "connection-state":
        if (payload && typeof payload === "object") {
          for (const listener of connectionListeners) listener(payload as HostConnectionState);
        }
        break;
      case "safe-area-insets":
        if (payload && typeof payload === "object") {
          applySafeAreaInsets(payload as AndroidSafeAreaInsets);
        }
        break;
      case "flush":
        void Promise.allSettled([...flushListeners].map((fn) => fn())).finally(() => {
          void callNative("window.flushed", {}).catch(() => undefined);
        });
        break;
      default:
        break;
    }
  };

  targetWindow.__inkshineAndroidHandleBack = () => {
    for (let i = backHandlers.length - 1; i >= 0; i -= 1) {
      const handler = backHandlers[i];
      if (handler?.()) return true;
    }
    return false;
  };

  function callNative<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const requestId = `req-${nextReqId++}`;
    return new Promise<T>((resolve, reject) => {
      pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      try {
        native.invoke(requestId, method, JSON.stringify(params));
      } catch (cause) {
        pending.delete(requestId);
        reject(cause);
      }
    });
  }

  async function callResult<T>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Result<T, AppError>> {
    try {
      return await callNative<Result<T, AppError>>(method, params);
    } catch (cause) {
      return err({ _tag: "IoError", path: method, cause: String(cause) });
    }
  }

  const assetOrigin =
    typeof targetWindow.location?.origin === "string" &&
    targetWindow.location.origin.startsWith("http")
      ? targetWindow.location.origin
      : "https://appassets.androidplatform.net";

  return {
    initialContext: {
      windowKey: rawInitial.windowKey ?? "android-default",
      workspaceRoot: rawInitial.workspaceRoot ?? null,
      initialFiles: rawInitial.initialFiles ?? [],
      ...(rawInitial.appVersion ? { appVersion: rawInitial.appVersion } : {}),
    },
    workspace: {
      getWorkspaceRoot: () => callNative<string | null>("workspace.getRoot"),
      listTree: (rootPath) => callResult("workspace.listTree", { rootPath }),
      listAllFiles: (rootPath) => callResult("workspace.listAllFiles", { rootPath }),
      readFile: (filePath) => callResult("workspace.readFile", { filePath }),
      statFile: (filePath) => callResult("workspace.statFile", { filePath }),
      writeFile: (filePath, content, expectedHash: ContentHash | null) =>
        callResult("workspace.writeFile", { filePath, content, expectedHash }),
      createFile: (filePath, initialContent) =>
        callResult("workspace.createFile", { filePath, initialContent }),
      renamePath: (oldPath, newPath) => callResult("workspace.renamePath", { oldPath, newPath }),
      trashPath: (targetPath) => callResult("workspace.trashPath", { targetPath }),
      searchInFolder: (rootPath, query, options) =>
        callResult("workspace.search", { rootPath, query, options }),
      listBacklinks: (rootPath, filePath) =>
        callResult("workspace.listBacklinks", { rootPath, filePath }),
      listSubdirectories: (dirPath) => callResult("workspace.listSubdirectories", { dirPath }),
      onExternalEvent(listener) {
        externalListeners.add(listener);
        return () => externalListeners.delete(listener);
      },
      resolveAssetUrl(docFilePath, relativeAssetPath) {
        if (/^(https?:|data:)/i.test(relativeAssetPath)) return relativeAssetPath;
        const params = new URLSearchParams({ doc: docFilePath, asset: relativeAssetPath });
        return `${assetOrigin}/inkshine-asset/?${params.toString()}`;
      },
    },
    settings: {
      loadSettings: () => callResult("settings.load"),
      saveSettings: (next: EditorSettings) => callResult("settings.save", { settings: next }),
      loadWindowSession: (windowKey) => callResult("settings.loadWindowSession", { windowKey }),
      saveWindowSession: (session: HotExitWindow) =>
        callResult("settings.saveWindowSession", { session }),
    },
    theme: {
      getActivePalette: () => callNative<ThemePalette>("theme.getActive"),
      onPaletteChange(listener) {
        themeListeners.add(listener);
        return () => themeListeners.delete(listener);
      },
    },
    windowControls: {
      platform: "android",
      showWindowControls: false,
      supportsMultipleWindows: false,
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      close: () => callNative<void>("window.close"),
      openFolderDialog: () => callNative<string | null>("window.openFolderDialog"),
      openFileDialog: () => callNative<string | null>("window.openFileDialog"),
      openExternalUrl: (url) => callNative<void>("window.openExternalUrl", { url }),
      onOpenPathsRequest(listener) {
        openPathsListeners.add(listener);
        return () => openPathsListeners.delete(listener);
      },
      onFlushRequest(flush) {
        flushListeners.add(flush);
        return () => flushListeners.delete(flush);
      },
      onBackRequest(handler) {
        backHandlers.push(handler);
        return () => {
          const idx = backHandlers.indexOf(handler);
          if (idx >= 0) backHandlers.splice(idx, 1);
        };
      },
      listKnownWorkspaces: () => callResult("workspaces.list"),
      forgetKnownWorkspace: (folderPath) => callResult("workspaces.forget", { folderPath }),
      openWorkspace: (folderPath, newWindow) =>
        callResult("workspaces.open", { folderPath, newWindow }),
    },
    gitDiff: {
      isGitRepo: (rootPath) => callNative<boolean>("git.isRepo", { rootPath }),
      getWorkingTreeStats: (rootPath) => callResult("git.workingTreeStats", { rootPath }),
      getFileDiffPair: (rootPath, filePath) =>
        callResult("git.fileDiffPair", { rootPath, filePath }),
    },
    reviewStore: {
      listComments: (projectRoot) => callResult("review.list", { projectRoot }),
      addComment: (projectRoot, input) => callResult("review.add", { projectRoot, input }),
      setStatus: (projectRoot, commentId, status) =>
        callResult("review.setStatus", { projectRoot, commentId, status }),
      deleteComment: (projectRoot, commentId) =>
        callResult("review.delete", { projectRoot, commentId }),
      exportPrompt: (projectRoot, filePath) =>
        callResult("review.exportPrompt", { projectRoot, filePath }),
      exportReviewFile: (projectRoot, filePath) =>
        callResult("review.exportFile", { projectRoot, filePath }),
    },
    connection: {
      getState: () => callNative<HostConnectionState>("connection.getState"),
      onStateChange(listener) {
        connectionListeners.add(listener);
        return () => connectionListeners.delete(listener);
      },
      connectTermux: (options) => callResult("connection.connectTermux", options ?? {}),
      connectRemote: (url, token) => callResult("connection.connectRemote", { url, token }),
      useLocalSaf: () => callResult("connection.useLocalSaf"),
      getTermuxSetupCommand: () => callNative<string>("connection.getTermuxSetupCommand"),
      requestTermuxPermission: () => callNative<boolean>("connection.requestTermuxPermission"),
      openTermuxApp: () => callNative<void>("connection.openTermuxApp"),
      listSshProfiles: () => callResult<readonly SshHostProfile[]>("connection.listSshProfiles"),
      saveSshProfile: (profile) =>
        callResult<SshHostProfile>("connection.saveSshProfile", { profile }),
      deleteSshProfile: (profileId) =>
        callResult<void>("connection.deleteSshProfile", { profileId }),
      listSshKeys: () => callResult<readonly SshKeyInfo[]>("connection.listSshKeys"),
      importSshKey: () => callResult<SshKeyInfo | null>("connection.importSshKey"),
      deleteSshKey: (keyId) => callResult<void>("connection.deleteSshKey", { keyId }),
      importSshConfig: () => callResult<readonly SshHostProfile[]>("connection.importSshConfig"),
      forgetSshKnownHost: (host, port) =>
        callResult<void>("connection.forgetSshKnownHost", { host, port }),
      connectSsh: (request: SshConnectRequest) =>
        callResult<SshConnectResult>("connection.connectSsh", { request }),
      reconnectSsh: (request?: SshReconnectRequest) =>
        callResult<SshConnectResult>("connection.reconnectSsh", { request: request ?? {} }),
      disconnectSsh: () => callResult<HostConnectionState>("connection.disconnectSsh"),
      getSshAgentStatus: () => callResult<SshAgentStatus>("connection.getSshAgentStatus"),
      setSshAgentConfig: (config) =>
        callResult<SshAgentStatus>("connection.setSshAgentConfig", {
          ...(config.ttlMinutes !== undefined ? { ttlMinutes: config.ttlMinutes } : {}),
          ...(config.lockOnScreenOff !== undefined
            ? { lockOnScreenOff: config.lockOnScreenOff }
            : {}),
        }),
      unlockSshKey: (request) =>
        callResult<SshAgentStatus>("connection.unlockSshKey", {
          keyId: request.keyId,
          ...(request.passphrase !== undefined ? { passphrase: request.passphrase } : {}),
        }),
      lockSshKey: (keyId) => callResult<SshAgentStatus>("connection.lockSshKey", { keyId }),
      lockAllSshKeys: () => callResult<SshAgentStatus>("connection.lockAllSshKeys"),
      generateSshKey: (request) =>
        callResult<SshKeyInfo>("connection.generateSshKey", {
          name: request.name,
          ...(request.enableBiometric !== undefined
            ? { enableBiometric: request.enableBiometric }
            : {}),
          ...(request.passphrase !== undefined ? { passphrase: request.passphrase } : {}),
        }),
      enableSshKeyBiometric: (request) =>
        callResult<SshKeyInfo>("connection.enableSshKeyBiometric", {
          keyId: request.keyId,
          ...(request.passphrase !== undefined ? { passphrase: request.passphrase } : {}),
        }),
      disableSshKeyBiometric: (keyId) =>
        callResult<SshKeyInfo>("connection.disableSshKeyBiometric", { keyId }),
    },
  };
}

export function createAndroidHostBridgeIfPresent(): InkshineHostBridge | null {
  const win = window as AndroidWindowGlobals;
  if (!win.__inkshineAndroidNative) return null;
  return createAndroidHostBridge(win.__inkshineAndroidNative, win);
}
