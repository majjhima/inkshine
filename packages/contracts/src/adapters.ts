import type { AppError, ContentHash } from "./brands.ts";
import type { Result } from "./result.ts";
import type {
  DirectoryEntry,
  EditorSettings,
  FileTreeNode,
  HostConnectionState,
  HotExitWindow,
  KnownWorkspace,
  ReviewComment,
  SearchMatch,
  SshAgentStatus,
  SshConnectRequest,
  SshConnectResult,
  SshHostProfile,
  SshKeyInfo,
  SshReconnectRequest,
  ThemePalette,
} from "./schemas.ts";

export interface DocumentSnapshot {
  readonly filePath: string;
  readonly content: string;
  readonly hash: ContentHash;
  readonly mtimeMs: number;
}

export interface FileStat {
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ino?: number;
}

export interface ExternalFileEvent {
  readonly kind: "changed" | "created" | "deleted" | "tree-changed";
  readonly filePath: string;
}

export type Unsubscribe = () => void;

/**
 * Resolves a Markdown-relative image or asset path against the active document path.
 * Desktop returns a confined custom protocol URL; a future remote web server returns
 * an authenticated HTTP URL.
 */
export type AssetResolver = (docFilePath: string, relativeAssetPath: string) => string;

/**
 * Transport-agnostic workspace boundary implemented locally in `workspace-fs`
 * (Electron IPC) and implementable over HTTP/WebSocket for remote web hosting.
 */
export interface Backlink {
  /** The file that contains the link. */
  readonly filePath: string;
  /** 1-based line of the link, and that line's text (trimmed, capped) for context. */
  readonly line: number;
  readonly text: string;
}

export interface WorkspaceAdapter {
  getWorkspaceRoot(): Promise<string | null>;
  listTree(rootPath: string): Promise<Result<readonly FileTreeNode[], AppError>>;
  listAllFiles(rootPath: string): Promise<Result<readonly string[], AppError>>;
  readFile(filePath: string): Promise<Result<DocumentSnapshot, AppError>>;
  statFile?(filePath: string): Promise<Result<FileStat, AppError>>;
  writeFile(
    filePath: string,
    content: string,
    expectedHash: ContentHash | null,
  ): Promise<Result<{ readonly hash: ContentHash; readonly mtimeMs: number }, AppError>>;
  createFile(
    filePath: string,
    initialContent?: string,
  ): Promise<Result<DocumentSnapshot, AppError>>;
  renamePath(
    oldPath: string,
    newPath: string,
  ): Promise<Result<{ readonly path: string }, AppError>>;
  trashPath(targetPath: string): Promise<Result<void, AppError>>;
  searchInFolder(
    rootPath: string,
    query: string,
    options?: { readonly caseSensitive?: boolean; readonly maxResults?: number },
  ): Promise<Result<readonly SearchMatch[], AppError>>;
  /** Markdown files under rootPath with a wikilink that resolves to filePath. */
  listBacklinks(rootPath: string, filePath: string): Promise<Result<readonly Backlink[], AppError>>;
  listSubdirectories?(dirPath?: string): Promise<
    Result<
      {
        readonly currentPath: string;
        readonly parentPath: string | null;
        readonly entries: readonly DirectoryEntry[];
      },
      AppError
    >
  >;
  onExternalEvent(listener: (event: ExternalFileEvent) => void): Unsubscribe;
  resolveAssetUrl(docFilePath: string, relativeAssetPath: string): string;
}

export interface SettingsAdapter {
  loadSettings(): Promise<Result<EditorSettings, AppError>>;
  saveSettings(settings: EditorSettings): Promise<Result<EditorSettings, AppError>>;
  loadWindowSession(windowKey: string): Promise<Result<HotExitWindow | null, AppError>>;
  saveWindowSession(session: HotExitWindow): Promise<Result<void, AppError>>;
}

export interface ThemeAdapter {
  getActivePalette(): Promise<ThemePalette>;
  onPaletteChange(listener: (palette: ThemePalette) => void): Unsubscribe;
}

export interface PendingCreateFileRequest {
  readonly filePath: string;
  readonly workspaceRoot: string;
  readonly isNewWorkspace: boolean;
  readonly closeWindowOnCancel: boolean;
}

export interface WindowControlAdapter {
  readonly platform: "linux" | "darwin" | "win32" | "web" | "android";
  readonly showWindowControls?: boolean;
  readonly supportsMultipleWindows?: boolean;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  openFolderDialog(): Promise<string | null>;
  openFileDialog(): Promise<string | null>;
  openExternalUrl?(url: string): Promise<void>;
  onOpenPathsRequest(listener: (paths: readonly string[]) => void): Unsubscribe;
  onOpenAboutRequest?(listener: () => void): Unsubscribe;
  onOpenSettingsRequest?(listener: () => void): Unsubscribe;
  onCreateFilePrompt?(
    listener: (requests: readonly PendingCreateFileRequest[]) => void,
  ): Unsubscribe;
  confirmCreateCliFile?(request: {
    readonly filePath: string;
    readonly workspaceRoot: string;
    readonly isNewWorkspace: boolean;
  }): Promise<
    Result<
      { readonly filePath: string; readonly workspaceRoot: string; readonly windowKey: string },
      AppError
    >
  >;
  dismissPendingLaunch?(): Promise<void>;
  /** Main calls this before the window closes; it closes once the returned promise settles. */
  onFlushRequest(flush: () => Promise<void>): Unsubscribe;
  /** Optional mobile back button / gesture handler; return true if handled to prevent app exit. */
  onBackRequest?(handler: () => boolean): Unsubscribe;
  listKnownWorkspaces(): Promise<Result<readonly KnownWorkspaceEntry[], AppError>>;
  forgetKnownWorkspace(folderPath: string): Promise<Result<void, AppError>>;
  /** Opens a folder in this window (returns its new key and root) or in another window (returns null). */
  openWorkspace(
    folderPath: string,
    newWindow: boolean,
  ): Promise<
    Result<{ readonly windowKey: string; readonly workspaceRoot: string } | null, AppError>
  >;
}

export interface KnownWorkspaceEntry extends KnownWorkspace {
  readonly exists: boolean;
}

export interface GitDiffFileStat {
  readonly filePath: string;
  readonly status: "M" | "A" | "D" | "R" | "?";
  readonly staged: boolean;
  readonly added: number;
  readonly removed: number;
}

export interface GitDiffAdapter {
  isGitRepo(rootPath: string): Promise<boolean>;
  getWorkingTreeStats(rootPath: string): Promise<Result<readonly GitDiffFileStat[], AppError>>;
  getFileDiffPair(
    rootPath: string,
    filePath: string,
  ): Promise<Result<{ readonly original: string; readonly modified: string }, AppError>>;
}

export interface ReviewStoreAdapter {
  listComments(projectRoot: string): Promise<Result<readonly ReviewComment[], AppError>>;
  addComment(
    projectRoot: string,
    input: Omit<
      ReviewComment,
      "id" | "schemaVersion" | "projectRoot" | "excerptHash" | "status" | "createdAt" | "updatedAt"
    >,
  ): Promise<Result<ReviewComment, AppError>>;
  setStatus(
    projectRoot: string,
    commentId: string,
    status: "open" | "resolved",
  ): Promise<Result<ReviewComment, AppError>>;
  deleteComment(projectRoot: string, commentId: string): Promise<Result<void, AppError>>;
  exportPrompt(projectRoot: string, filePath?: string): Promise<Result<string, AppError>>;
  exportReviewFile?(
    projectRoot: string,
    filePath?: string,
  ): Promise<Result<{ readonly filePath: string; readonly markdown: string }, AppError>>;
}

export interface HostConnectionAdapter {
  getState(): Promise<HostConnectionState>;
  onStateChange(listener: (state: HostConnectionState) => void): Unsubscribe;
  connectTermux?(options?: {
    readonly autoStart?: boolean;
  }): Promise<Result<HostConnectionState, AppError>>;
  connectRemote(url: string, token: string): Promise<Result<HostConnectionState, AppError>>;
  useLocalSaf?(): Promise<Result<HostConnectionState, AppError>>;
  useLocal?(): Promise<Result<HostConnectionState, AppError>>;
  getTermuxSetupCommand?(): Promise<string>;
  getRemoteHostShimPath?(): Promise<string>;
  requestTermuxPermission?(): Promise<boolean>;
  openTermuxApp?(): Promise<void>;
  listSshProfiles?(): Promise<Result<readonly SshHostProfile[], AppError>>;
  saveSshProfile?(
    profile: Omit<SshHostProfile, "id"> & { readonly id?: string },
  ): Promise<Result<SshHostProfile, AppError>>;
  deleteSshProfile?(profileId: string): Promise<Result<void, AppError>>;
  listSshKeys?(): Promise<Result<readonly SshKeyInfo[], AppError>>;
  importSshKey?(): Promise<Result<SshKeyInfo | null, AppError>>;
  deleteSshKey?(keyId: string): Promise<Result<void, AppError>>;
  importSshConfig?(): Promise<Result<readonly SshHostProfile[], AppError>>;
  forgetSshKnownHost?(host: string, port: number): Promise<Result<void, AppError>>;
  connectSsh?(request: SshConnectRequest): Promise<Result<SshConnectResult, AppError>>;
  reconnectSsh?(request?: SshReconnectRequest): Promise<Result<SshConnectResult, AppError>>;
  disconnectSsh?(): Promise<Result<HostConnectionState, AppError>>;
  getSshAgentStatus?(): Promise<Result<SshAgentStatus, AppError>>;
  setSshAgentConfig?(config: {
    readonly ttlMinutes?: number;
    readonly lockOnScreenOff?: boolean;
  }): Promise<Result<SshAgentStatus, AppError>>;
  unlockSshKey?(request: {
    readonly keyId: string;
    readonly passphrase?: string;
  }): Promise<Result<SshAgentStatus, AppError>>;
  lockSshKey?(keyId: string): Promise<Result<SshAgentStatus, AppError>>;
  lockAllSshKeys?(): Promise<Result<SshAgentStatus, AppError>>;
  generateSshKey?(request: {
    readonly name: string;
    readonly enableBiometric?: boolean;
    readonly passphrase?: string;
  }): Promise<Result<SshKeyInfo, AppError>>;
  enableSshKeyBiometric?(request: {
    readonly keyId: string;
    readonly passphrase?: string;
  }): Promise<Result<SshKeyInfo, AppError>>;
  disableSshKeyBiometric?(keyId: string): Promise<Result<SshKeyInfo, AppError>>;
}

export interface AppRuntimeInfo {
  readonly appVersion: string;
  readonly distribution?: "appimage" | "packaged" | "portable" | "development";
  readonly electronVersion?: string;
  readonly chromiumVersion?: string;
  readonly nodeVersion?: string;
}

export interface InkshineHostBridge {
  readonly workspace: WorkspaceAdapter;
  readonly settings: SettingsAdapter;
  readonly theme: ThemeAdapter;
  readonly windowControls: WindowControlAdapter;
  readonly gitDiff?: GitDiffAdapter;
  readonly reviewStore?: ReviewStoreAdapter;
  readonly connection?: HostConnectionAdapter;
  readonly initialContext: {
    readonly windowId?: number;
    readonly windowKey: string;
    readonly workspaceRoot: string | null;
    readonly initialFiles: readonly string[];
    readonly pendingCreateFiles?: readonly PendingCreateFileRequest[];
    readonly appVersion?: string;
    readonly runtimeInfo?: AppRuntimeInfo;
  };
}
