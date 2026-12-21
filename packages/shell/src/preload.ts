import type {
  ContentHash,
  EditorSettings,
  ExternalFileEvent,
  HostConnectionState,
  HotExitWindow,
  InkshineHostBridge,
  PendingCreateFileRequest,
  SshConnectRequest,
  SshReconnectRequest,
  ThemePalette,
} from "@inkshine/contracts";
import type { ElectronModule } from "./electron-types.ts";

const { contextBridge, ipcRenderer } = require("electron") as ElectronModule;

function readInitialContext(): InkshineHostBridge["initialContext"] {
  return ipcRenderer.sendSync("window:get-context") as InkshineHostBridge["initialContext"];
}

const initialContext = readInitialContext();
const platform =
  process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux";

const hostBridge: InkshineHostBridge = {
  initialContext,
  workspace: {
    getWorkspaceRoot: () => ipcRenderer.invoke("workspace:get-root") as Promise<string | null>,
    listTree: (rootPath) => ipcRenderer.invoke("workspace:list-tree", rootPath) as never,
    listAllFiles: (rootPath) => ipcRenderer.invoke("workspace:list-all-files", rootPath) as never,
    readFile: (filePath) => ipcRenderer.invoke("workspace:read-file", filePath) as never,
    statFile: (filePath) => ipcRenderer.invoke("workspace:stat-file", filePath) as never,
    writeFile: (filePath, content, expectedHash: ContentHash | null) =>
      ipcRenderer.invoke("workspace:write-file", filePath, content, expectedHash) as never,
    createFile: (filePath, initialContent) =>
      ipcRenderer.invoke("workspace:create-file", filePath, initialContent) as never,
    renamePath: (oldPath, newPath) =>
      ipcRenderer.invoke("workspace:rename-path", oldPath, newPath) as never,
    trashPath: (targetPath) => ipcRenderer.invoke("workspace:trash-path", targetPath) as never,
    searchInFolder: (rootPath, query, options) =>
      ipcRenderer.invoke("workspace:search", rootPath, query, options) as never,
    listBacklinks: (rootPath, filePath) =>
      ipcRenderer.invoke("workspace:list-backlinks", rootPath, filePath) as never,
    listSubdirectories: (dirPath) =>
      ipcRenderer.invoke("workspace:list-subdirectories", dirPath) as never,
    onExternalEvent(listener) {
      const handler = (_ev: unknown, payload: unknown) => listener(payload as ExternalFileEvent);
      ipcRenderer.on("workspace:external-event", handler);
      return () => ipcRenderer.removeListener("workspace:external-event", handler);
    },
    resolveAssetUrl(docFilePath, relativeAssetPath) {
      if (/^https?:\/\//i.test(relativeAssetPath)) return relativeAssetPath;
      const params = new URLSearchParams({
        ...(typeof initialContext.windowId === "number"
          ? { win: String(initialContext.windowId) }
          : {}),
        doc: docFilePath,
        asset: relativeAssetPath,
      });
      return `inkshine-asset://local/?${params.toString()}`;
    },
  },
  settings: {
    loadSettings: () => ipcRenderer.invoke("settings:load") as never,
    saveSettings: (settings: EditorSettings) =>
      ipcRenderer.invoke("settings:save", settings) as never,
    loadWindowSession: (windowKey: string) =>
      ipcRenderer.invoke("settings:load-window-session", windowKey) as never,
    saveWindowSession: (session: HotExitWindow) =>
      ipcRenderer.invoke("settings:save-window-session", session) as never,
  },
  theme: {
    getActivePalette: () => ipcRenderer.invoke("theme:get-active") as Promise<ThemePalette>,
    onPaletteChange(listener) {
      const handler = (_ev: unknown, palette: unknown) => listener(palette as ThemePalette);
      ipcRenderer.on("theme:palette-changed", handler);
      return () => ipcRenderer.removeListener("theme:palette-changed", handler);
    },
  },
  windowControls: {
    platform,
    showWindowControls: platform !== "linux",
    minimize: () => ipcRenderer.invoke("window:minimize") as Promise<void>,
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize") as Promise<void>,
    close: () => ipcRenderer.invoke("window:close") as Promise<void>,
    openFolderDialog: () =>
      ipcRenderer.invoke("window:open-folder-dialog") as Promise<string | null>,
    openFileDialog: () => ipcRenderer.invoke("window:open-file-dialog") as Promise<string | null>,
    openExternalUrl: (url) => ipcRenderer.invoke("window:open-external-url", url) as Promise<void>,
    listKnownWorkspaces: () => ipcRenderer.invoke("workspaces:list") as never,
    forgetKnownWorkspace: (folderPath) =>
      ipcRenderer.invoke("workspaces:forget", folderPath) as never,
    openWorkspace: (folderPath, newWindow) =>
      ipcRenderer.invoke("workspaces:open", folderPath, newWindow) as never,
    onOpenPathsRequest(listener) {
      const handler = (_ev: unknown, paths: unknown) => listener(paths as readonly string[]);
      ipcRenderer.on("window:open-paths", handler);
      return () => ipcRenderer.removeListener("window:open-paths", handler);
    },
    onOpenAboutRequest(listener) {
      const handler = () => listener();
      ipcRenderer.on("window:open-about", handler);
      return () => ipcRenderer.removeListener("window:open-about", handler);
    },
    onOpenSettingsRequest(listener) {
      const handler = () => listener();
      ipcRenderer.on("window:open-settings", handler);
      return () => ipcRenderer.removeListener("window:open-settings", handler);
    },
    onCreateFilePrompt(listener) {
      const handler = (_ev: unknown, requests: unknown) =>
        listener(requests as readonly PendingCreateFileRequest[]);
      ipcRenderer.on("window:confirm-create-files", handler);
      return () => ipcRenderer.removeListener("window:confirm-create-files", handler);
    },
    confirmCreateCliFile: (request) =>
      ipcRenderer.invoke("workspace:confirm-cli-create", request) as never,
    dismissPendingLaunch: () =>
      ipcRenderer.invoke("window:dismiss-pending-launch") as Promise<void>,
    onFlushRequest(flush) {
      const handler = () => {
        void flush().finally(() => ipcRenderer.send("window:flushed"));
      };
      ipcRenderer.on("window:flush", handler);
      return () => ipcRenderer.removeListener("window:flush", handler);
    },
  },
  gitDiff: {
    isGitRepo: (rootPath) => ipcRenderer.invoke("git:is-repo", rootPath) as Promise<boolean>,
    getWorkingTreeStats: (rootPath) =>
      ipcRenderer.invoke("git:working-tree-stats", rootPath) as never,
    getFileDiffPair: (rootPath, filePath) =>
      ipcRenderer.invoke("git:file-diff-pair", rootPath, filePath) as never,
  },
  reviewStore: {
    listComments: (projectRoot) => ipcRenderer.invoke("review:list", projectRoot) as never,
    addComment: (projectRoot, input) =>
      ipcRenderer.invoke("review:add", projectRoot, input) as never,
    setStatus: (projectRoot, commentId, status) =>
      ipcRenderer.invoke("review:set-status", projectRoot, commentId, status) as never,
    deleteComment: (projectRoot, commentId) =>
      ipcRenderer.invoke("review:delete", projectRoot, commentId) as never,
    exportPrompt: (projectRoot, filePath) =>
      ipcRenderer.invoke("review:export-prompt", projectRoot, filePath) as never,
    exportReviewFile: (projectRoot, filePath) =>
      ipcRenderer.invoke("review:export-file", projectRoot, filePath) as never,
  },
  connection: {
    getState: () => ipcRenderer.invoke("connection:get-state") as Promise<HostConnectionState>,
    onStateChange(listener) {
      const handler = (_ev: unknown, state: unknown) => listener(state as HostConnectionState);
      ipcRenderer.on("connection:state-changed", handler);
      return () => ipcRenderer.removeListener("connection:state-changed", handler);
    },
    useLocal: () => ipcRenderer.invoke("connection:use-local") as never,
    connectRemote: (url, token) =>
      ipcRenderer.invoke("connection:connect-remote", url, token) as never,
    getRemoteHostShimPath: () => ipcRenderer.invoke("connection:get-shim-path") as Promise<string>,
    listSshProfiles: () => ipcRenderer.invoke("connection:list-ssh-profiles") as never,
    saveSshProfile: (profile) =>
      ipcRenderer.invoke("connection:save-ssh-profile", profile) as never,
    deleteSshProfile: (profileId) =>
      ipcRenderer.invoke("connection:delete-ssh-profile", profileId) as never,
    listSshKeys: () => ipcRenderer.invoke("connection:list-ssh-keys") as never,
    importSshKey: () => ipcRenderer.invoke("connection:import-ssh-key") as never,
    deleteSshKey: (keyId) => ipcRenderer.invoke("connection:delete-ssh-key", keyId) as never,
    importSshConfig: () => ipcRenderer.invoke("connection:import-ssh-config") as never,
    forgetSshKnownHost: (host, port) =>
      ipcRenderer.invoke("connection:forget-ssh-known-host", host, port) as never,
    connectSsh: (request: SshConnectRequest) =>
      ipcRenderer.invoke("connection:connect-ssh", request) as never,
    reconnectSsh: (request?: SshReconnectRequest) =>
      ipcRenderer.invoke("connection:reconnect-ssh", request ?? {}) as never,
    disconnectSsh: () => ipcRenderer.invoke("connection:disconnect-ssh") as never,
  },
};

contextBridge.exposeInMainWorld("__inkshineHost", hostBridge);
