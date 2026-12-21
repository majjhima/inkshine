<script lang="ts">
  import { EditorView } from "@codemirror/view";
  import type {
    Backlink,
    ContentHash,
    EditorMode,
    EditorSettings,
    FileTreeNode,
    GitDiffFileStat,
    HostConnectionState,
    InkshineHostBridge,
    KnownWorkspaceEntry,
    LineEndingPreference,
    PendingCreateFileRequest,
    ReviewComment,
    SearchMatch,
    SshHostKeyChallenge,
    SshReconnectRequest,
    ThemePalette,
    ThemePreference,
  } from "@inkshine/contracts";
  import {
    DEFAULT_SETTINGS,
    newNotePathForWikilink,
    resolveWikilink,
    wikilinkNameFor,
  } from "@inkshine/contracts";
  import {
    applyExternalReload,
    buildEnsureTrailingNewlineTransaction,
    buildNormalizeLineEndingsTransaction,
    createManagedEditorState,
    detectDocumentLineEnding,
    detectRawLineEnding,
    getStateLineEnding,
    jumpToLine,
    type LineEnding,
    type ManagedEditorState,
    type RawLineEndingState,
    reconfigureLineEnding,
    reconfigureMode,
    reconfigureReadOnly,
    reconfigureThemeMode,
    reconfigureVim,
    reconfigureWordWrap,
    isMarkdownFile,
    refreshWikilinks,
    type WikilinkHost,
    type Text,
    textOf,
  } from "@inkshine/editor-core";
  import { onMount } from "svelte";
  import AboutDialog from "./components/AboutDialog.svelte";
  import CommandPalette, { type PaletteItem } from "./components/CommandPalette.svelte";
  import ChangesPanel from "./components/ChangesPanel.svelte";
  import ConflictBanner from "./components/ConflictBanner.svelte";
  import ConnectionDialog from "./components/ConnectionDialog.svelte";
  import CreateFileDialog from "./components/CreateFileDialog.svelte";
  import DiffViewer from "./components/DiffViewer.svelte";
  import FileTreeNodeView from "./components/FileTreeNodeView.svelte";
  import ImageViewer from "./components/ImageViewer.svelte";
  import MobileEditorToolbar from "./components/MobileEditorToolbar.svelte";
  import BacklinksPanel from "./components/BacklinksPanel.svelte";
  import ReviewPanel from "./components/ReviewPanel.svelte";
  import SearchPanel from "./components/SearchPanel.svelte";
  import SettingsDialog from "./components/SettingsDialog.svelte";
  import SshReconnectDialog from "./components/SshReconnectDialog.svelte";
  import WorkspaceSelector from "./components/WorkspaceSelector.svelte";
  import { createAndroidHostBridgeIfPresent } from "./lib/android-bridge.ts";
  import { createBrowserDemoBridge } from "./lib/demo-bridge.ts";
  import { describeLineEndingStatus } from "./lib/line-ending-status.ts";
  import {
    EMPTY_NAV_HISTORY,
    findHeadingLineInText,
    type NavHistoryState,
    type NavLocation,
    pushNavHistory,
    stepNavBack,
    stepNavForward,
  } from "./lib/navigation.ts";
  import { matchesWorkspaceFile, normalizePath, samePath } from "./lib/path-utils.ts";
  import { applyPaletteToDocument } from "./lib/theme-css.ts";

  interface TextTab {
    readonly id: string;
    kind: "text";
    filePath: string;
    name: string;
    managed: ManagedEditorState;
    savedHash: ContentHash | null;
    // Kept as CodeMirror Text so the dirty check is Text.eq (shares tree nodes), not a full string copy.
    savedDoc: Text;
    doc: Text;
    dirty: boolean;
    lineEnding: LineEnding;
    rawLineEnding: RawLineEndingState;
    savedLineEnding: RawLineEndingState;
    lineEndingNormalized: boolean;
    mode: EditorMode;
    isSvg: boolean;
    svgPreview: boolean;
    scrollTop: number | null;
    scrollLeft: number | null;
    cursorLine: number;
    cursorCol: number;
    cursorOffset: number;
    externallyUpdatedAt: number | null;
    conflictDiskContent: string | null;
    deletedOnDisk: boolean;
  }

  interface ImageTab {
    readonly id: string;
    kind: "image";
    filePath: string;
    name: string;
    imageUrl: string;
    imageSignature: string | null;
    dirty: false;
    mode: EditorMode;
    cursorLine: number;
    cursorCol: number;
    cursorOffset: number;
    externallyUpdatedAt: number | null;
    conflictDiskContent: null;
    deletedOnDisk: boolean;
  }

  type OpenTab = TextTab | ImageTab;

  const RASTER_IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;
  const SVG_EXT = /\.svg$/i;
  function isRasterImageFile(p: string): boolean {
    return RASTER_IMAGE_EXT.test(p.trim());
  }
  function isSvgFile(p: string): boolean {
    return SVG_EXT.test(p.trim());
  }
  function svgDataUrl(svgSource: string): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgSource)}`;
  }

  const hostBridge: InkshineHostBridge =
    (window as unknown as { __inkshineHost?: InkshineHostBridge }).__inkshineHost ??
    createAndroidHostBridgeIfPresent() ??
    createBrowserDemoBridge();

  let isCompact = $state(
    typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches,
  );
  let isTouch = $state(
    typeof window !== "undefined" &&
      (window.matchMedia("(pointer: coarse)").matches ||
        hostBridge.windowControls.platform === "android"),
  );
  const isDesktopPlatform =
    hostBridge.windowControls.platform === "linux" ||
    hostBridge.windowControls.platform === "darwin" ||
    hostBridge.windowControls.platform === "win32";
  const appVersion =
    hostBridge.initialContext.appVersion ??
    (typeof __INKSHINE_VERSION__ === "string" ? __INKSHINE_VERSION__ : "0.0.0-dev");
  const runtimeInfo = hostBridge.initialContext.runtimeInfo;
  let aboutDialogOpen = $state(false);
  let settingsDialogOpen = $state(false);
  const defaultLineEnding: LineEnding =
    hostBridge.windowControls.platform === "win32" ? "\r\n" : "\n";
  const MAX_REMEMBERED_FILE_LINE_ENDINGS = 200;

  function lineEndingToPref(ending: LineEnding): LineEndingPreference {
    return ending === "\r\n" ? "crlf" : "lf";
  }

  function prefToLineEnding(pref?: LineEndingPreference): LineEnding | undefined {
    if (pref === "crlf") return "\r\n";
    if (pref === "lf") return "\n";
    return undefined;
  }

  function preferredLineEndingFor(filePath: string): LineEnding | undefined {
    const map = settings.fileLineEndings;
    if (!map) return undefined;
    return prefToLineEnding(map[normalizePath(filePath)] ?? map[filePath]);
  }

  function rememberFileLineEnding(filePath: string, ending: LineEnding) {
    const norm = normalizePath(filePath);
    const nextMap: Record<string, LineEndingPreference> = { ...(settings.fileLineEndings ?? {}) };
    delete nextMap[filePath];
    delete nextMap[norm];
    nextMap[norm] = lineEndingToPref(ending);
    const keys = Object.keys(nextMap);
    while (keys.length > MAX_REMEMBERED_FILE_LINE_ENDINGS) {
      const oldest = keys.shift();
      if (oldest !== undefined) delete nextMap[oldest];
    }
    return updateSettings({ fileLineEndings: nextMap });
  }

  function computeTabDirty(tab: TextTab, doc: Text): boolean {
    if (!doc.eq(tab.savedDoc)) return true;
    if (
      (tab.savedLineEnding === "\n" || tab.savedLineEnding === "\r\n") &&
      tab.lineEnding !== tab.savedLineEnding
    ) {
      return true;
    }
    if (tab.savedLineEnding === "mixed" && tab.lineEndingNormalized) return true;
    if (tab.savedLineEnding === "none" && tab.lineEndingNormalized && doc.length > 0) {
      return true;
    }
    return false;
  }
  let connectionState = $state<HostConnectionState>({
    mode: hostBridge.windowControls.platform === "android" ? "local-saf" : "local",
    status: "connected",
  });
  let connectionDialogOpen = $state(false);
  let sshReconnectDialogOpen = $state(false);
  let sshReconnecting = $state(false);
  let sshReconnectError = $state<string | null>(null);
  let sshReconnectPassphraseRequired = $state(false);
  let sshReconnectHostKeyChallenge = $state<SshHostKeyChallenge | null>(null);
  let sshReconnectRemoteDisabled = $state(false);
  let lastHandledReconnectTrigger = 0;
  let pendingAutoReconnectTrigger: number | null = null;

  let settings = $state<EditorSettings>({ ...DEFAULT_SETTINGS });
  let palette = $state<ThemePalette | null>(null);
  let workspaceRoot = $state<string | null>(hostBridge.initialContext.workspaceRoot);
  // Changes when this window switches folder in place (hot-exit sessions are keyed per folder)
  let windowKey = hostBridge.initialContext.windowKey;
  const windowKeyByHostRoot = new Map<string, string>();
  const connHostKey = (c: HostConnectionState) =>
    `${c.mode}|${c.sshTarget ?? ""}|${c.serverUrl ?? ""}`;

  function resolveSessionWindowKey(conn: HostConnectionState, root: string | null): string {
    const cacheKey = `${connHostKey(conn)}|${root ?? ""}`;
    const existing = windowKeyByHostRoot.get(cacheKey);
    if (existing) return existing;
    let hash = 2166136261;
    for (let i = 0; i < cacheKey.length; i += 1) {
      hash ^= cacheKey.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const generated = `${conn.mode}-${(hash >>> 0).toString(16).padStart(8, "0")}`;
    windowKeyByHostRoot.set(cacheKey, generated);
    return generated;
  }
  let tree = $state<readonly FileTreeNode[]>([]);
  let allFiles = $state<readonly string[]>([]);
  let expandedDirs = $state<Set<string>>(new Set());
  let nextTabId = 1;
  const createTabId = () => `tab-${nextTabId++}`;
  let tabs = $state<OpenTab[]>([]);
  let activePath = $state<string | null>(null);
  let pendingClosePath = $state<string | null>(null);
  const pendingCloseTab = $derived(
    pendingClosePath ? (tabs.find((t) => samePath(t.filePath, pendingClosePath)) ?? null) : null,
  );
  let pendingCreateQueue = $state<PendingCreateFileRequest[]>([
    ...(hostBridge.initialContext.pendingCreateFiles ?? []),
  ]);
  const activeCreateRequest = $derived(pendingCreateQueue[0] ?? null);
  let createFileBusy = $state(false);
  let createFileError = $state<string | null>(null);
  let tabsStripEl = $state<HTMLDivElement | undefined>(undefined);
  let tabsOverflowing = $state(false);
  let tabOverflowMenuOpen = $state(false);
  let sidebarDragWidth = $state<number | null>(null);
  let sidebarTab = $state<"files" | "search" | "changes">("files");
  let statusNotice = $state<string | null>(null);
  let navHistory = $state<NavHistoryState>(EMPTY_NAV_HISTORY);
  const canGoBack = $derived(navHistory.back.length > 0);
  const canGoForward = $derived(navHistory.forward.length > 0);

  // M3: Git working-tree changes, active diff view, and central AI review comments
  let isGitRepo = $state(false);
  let gitLoading = $state(false);
  let gitStats = $state<readonly GitDiffFileStat[]>([]);
  let activeDiff = $state<{
    filePath: string;
    original: string;
    modified: string;
    source: "git" | "conflict";
    tabFilePath?: string;
  } | null>(null);
  let reviewComments = $state<readonly ReviewComment[]>([]);
  let reviewCollapsed = $state(false);
  let fileCommentDraft = $state<{
    filePath: string;
    startLine: number;
    endLine: number;
    excerpt: string;
    body: string;
  } | null>(null);
  let fileCommentInputEl = $state<HTMLTextAreaElement | undefined>(undefined);
  let gitRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let gitRefreshSeq = 0;

  // Inline sidebar file operations (Electron does not support window.prompt / window.confirm)
  let creatingInDir = $state<string | null>(null);
  let rootCreateDraft = $state("");
  let rootCreateInputEl = $state<HTMLInputElement | undefined>(undefined);
  let renamingPath = $state<string | null>(null);
  let confirmingTrashPath = $state<string | null>(null);

  let paletteOpen = $state(false);
  let paletteKind = $state<"files" | "commands">("files");
  let workspaceSelectorOpen = $state(false);
  let knownWorkspaces = $state<readonly KnownWorkspaceEntry[]>([]);

  let searchQuery = $state("");
  let searchCaseSensitive = $state(false);
  let searchBusy = $state(false);
  let searchResults = $state<readonly SearchMatch[]>([]);
  let searchPanelRef = $state<SearchPanel | undefined>(undefined);

  let editorHostEl: HTMLDivElement | undefined;
  let editorView = $state.raw<EditorView | null>(null);
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let hotExitTimer: ReturnType<typeof setTimeout> | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let treeRefreshSeq = 0;
  let openTabsSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let workspaceEpoch = 0;
  const diskCheckSeq = new Map<string, number>();
  let diffRefreshSeq = 0;
  let imageReloadSeq = 0;
  let settingsSaveQueue: Promise<unknown> = Promise.resolve();
  let themeUpdateSeq = 0;
  let suppressAutoSchedule = 0;

  const activeTab = $derived(tabs.find((t) => samePath(t.filePath, activePath)) ?? null);
  const activeTextTab = $derived(activeTab?.kind === "text" ? activeTab : null);
  const activeLineEndingStatus = $derived(
    activeTextTab
      ? describeLineEndingStatus({
          rawLineEnding: activeTextTab.rawLineEnding,
          activeLineEnding: activeTextTab.lineEnding,
          systemDefaultLineEnding: defaultLineEnding,
        })
      : null,
  );
  const showLineEndingStatus = $derived(
    activeLineEndingStatus !== null && (!isCompact || activeLineEndingStatus.isWarning),
  );
  const sshEditLocked = $derived(
    connectionState.mode === "ssh" &&
      connectionState.status !== "connected" &&
      (tabs.length > 0 || workspaceRoot !== null),
  );

  $effect(() => {
    const locked = sshEditLocked;
    const view = editorView;
    const tab = activeTextTab;
    if (view && tab) {
      reconfigureReadOnly(view, tab.managed, locked);
      if (locked) {
        view.contentDOM.blur();
      }
    }
  });

  function clearSshReconnectUi() {
    sshReconnectError = null;
    sshReconnectPassphraseRequired = false;
    sshReconnectHostKeyChallenge = null;
    sshReconnectRemoteDisabled = false;
  }

  function formatReconnectAppError(error: { _tag: string; cause?: string; message?: string }): string {
    if (error._tag === "IoError" && error.cause) return error.cause;
    if ((error._tag === "UnsupportedError" || error._tag === "ValidationError") && error.message) {
      return error.message;
    }
    return `Reconnect failed: ${error._tag}`;
  }

  async function attemptSshReconnect(creds?: SshReconnectRequest) {
    if (!hostBridge.connection?.reconnectSsh || sshReconnecting) return;
    sshReconnecting = true;
    clearSshReconnectUi();
    try {
      const res = await hostBridge.connection.reconnectSsh(creds);
      if (!res.ok) {
        sshReconnectError = formatReconnectAppError(res.error);
        if (!connectionDialogOpen && sshEditLocked) {
          sshReconnectDialogOpen = true;
        }
        return;
      }
      const outcome = res.value;
      if (outcome.connected) {
        sshReconnectDialogOpen = false;
        pendingAutoReconnectTrigger = null;
        clearSshReconnectUi();
        return;
      }
      sshReconnectPassphraseRequired = Boolean(outcome.passphraseRequired);
      sshReconnectHostKeyChallenge = outcome.hostKeyChallenge ?? null;
      sshReconnectRemoteDisabled = Boolean(outcome.remoteHostDisabled);
      sshReconnectError = outcome.errorMessage ?? "SSH reconnect failed.";
      if (!connectionDialogOpen && sshEditLocked) {
        sshReconnectDialogOpen = true;
      }
    } catch (cause) {
      sshReconnectError = cause instanceof Error ? cause.message : String(cause);
      if (!connectionDialogOpen && sshEditLocked) {
        sshReconnectDialogOpen = true;
      }
    } finally {
      sshReconnecting = false;
    }
  }

  async function disconnectFromReconnectDialog() {
    sshReconnectDialogOpen = false;
    pendingAutoReconnectTrigger = null;
    clearSshReconnectUi();
    if (!hostBridge.connection?.disconnectSsh) return;
    await hostBridge.connection.disconnectSsh();
  }

  function maybeRunPendingAutoReconnect() {
    if (
      pendingAutoReconnectTrigger === null ||
      document.visibilityState !== "visible" ||
      !sshEditLocked ||
      sshReconnecting ||
      connectionDialogOpen
    ) {
      return;
    }
    lastHandledReconnectTrigger = pendingAutoReconnectTrigger;
    pendingAutoReconnectTrigger = null;
    const auth = connectionState.sshAuthRequired ?? "none";
    if (auth === "none" || auth === "biometric") {
      void attemptSshReconnect();
    } else if (!connectionDialogOpen) {
      sshReconnectDialogOpen = true;
    }
  }

  let backlinks = $state<readonly Backlink[]>([]);
  let backlinksCollapsed = $state(false);
  // Bumped when files are saved, changed on disk, or added/removed, so backlinks re-query.
  let backlinksVersion = $state(0);
  const showBacklinks = $derived(
    settings.backlinksEnabled &&
      workspaceRoot !== null &&
      activePath !== null &&
      isMarkdownFile(activePath),
  );

  $effect(() => {
    const root = workspaceRoot;
    const path = activePath;
    void backlinksVersion;
    if (
      !settings.backlinksEnabled ||
      !root ||
      !path ||
      !isMarkdownFile(path) ||
      !settings.sidebarVisible
    ) {
      backlinks = [];
      return;
    }
    let stale = false;
    // Debounced: an agent rewriting many files would otherwise start one folder walk per file
    const timer = setTimeout(() => {
      void hostBridge.workspace.listBacklinks(root, path).then((res) => {
        if (!stale) backlinks = res.ok ? res.value : [];
      });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });
  const isCreatingAtRoot = $derived(workspaceRoot !== null && creatingInDir === workspaceRoot);

  $effect(() => {
    if (isCreatingAtRoot) {
      rootCreateDraft = "";
      queueMicrotask(() => rootCreateInputEl?.focus());
    }
  });

  function basename(p: string): string {
    return p.split(/[\\/]/).pop() || p;
  }

  function dirname(p: string): string {
    const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return idx > 0 ? p.slice(0, idx) : p;
  }

  function joinPath(dir: string, rel: string): string {
    const cleanDir = dir.replace(/[\\/]+$/, "");
    const cleanRel = rel.replace(/^[\\/]+/, "");
    return `${cleanDir}/${cleanRel}`;
  }

  // Link target -> file, cleared whenever the file list changes (isResolved runs on every redraw).
  let resolveCache = new Map<string, string | null>();
  function resolveLink(target: string): string | null {
    const key = target.trim().toLowerCase();
    let hit = resolveCache.get(key);
    if (hit === undefined) {
      hit = resolveWikilink(target, allFiles, workspaceRoot);
      resolveCache.set(key, hit);
    }
    return hit;
  }

  function resolveRelativePath(baseDir: string, rel: string): string {
    if (rel.startsWith("/")) return rel;
    const parts = baseDir.replace(/\\/g, "/").split("/");
    for (const seg of rel.replace(/\\/g, "/").split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (parts.length > 1) parts.pop();
      } else {
        parts.push(seg);
      }
    }
    return parts.join("/") || "/";
  }

  function captureCurrentLocation(): NavLocation | null {
    const tab = activeTab;
    if (!tab) return null;
    return {
      filePath: tab.filePath,
      line: tab.cursorLine,
      col: tab.cursorCol,
      scrollTop:
        tab.kind === "text" && editorView && !(tab.isSvg && tab.svgPreview)
          ? editorView.scrollDOM.scrollTop
          : 0,
    };
  }

  function recordNavigationOrigin(to?: { filePath: string; line?: number }) {
    const from = captureCurrentLocation();
    if (!from) return;
    navHistory = pushNavHistory(navHistory, from, to);
  }

  async function navigateToLocation(loc: NavLocation) {
    await openFile(loc.filePath, {
      jumpLine: loc.line,
      jumpCol: loc.col,
      skipHistory: true,
    });
    if (editorView && activePath === loc.filePath) {
      const view = editorView;
      requestAnimationFrame(() => {
        if (activePath !== loc.filePath || editorView !== view) return;
        view.scrollDOM.scrollTop = loc.scrollTop;
      });
    }
  }

  async function goBack() {
    const { nextState, target } = stepNavBack(navHistory, captureCurrentLocation());
    navHistory = nextState;
    if (target) await navigateToLocation(target);
  }

  async function goForward() {
    const { nextState, target } = stepNavForward(navHistory, captureCurrentLocation());
    navHistory = nextState;
    if (target) await navigateToLocation(target);
  }

  async function openDocumentLink(rawHref: string, fromFile: string) {
    const trimmed = rawHref.trim();
    if (!trimmed) return;
    if (/^(https?:|mailto:)/i.test(trimmed)) {
      if (hostBridge.windowControls.openExternalUrl) {
        await hostBridge.windowControls.openExternalUrl(trimmed);
      } else {
        window.open(trimmed, "_blank", "noopener,noreferrer");
      }
      return;
    }
    const hashIdx = trimmed.indexOf("#");
    const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : "";
    const lineMatch = /^L(\d+)$/i.exec(hashPart);
    const jumpLine = lineMatch ? Number.parseInt(lineMatch[1] ?? "0", 10) : undefined;
    const jumpFragment = !jumpLine && hashPart ? hashPart : undefined;

    if (!pathPart) {
      if (jumpLine || jumpFragment) {
        await openFile(fromFile, { jumpLine, jumpFragment });
      }
      return;
    }

    let decoded = pathPart;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      // Keep original if percent-encoding is malformed
    }
    const resolved = resolveRelativePath(dirname(fromFile), decoded);
    await openFile(resolved, { jumpLine, jumpFragment });
  }

  function wikilinkHostFor(getFromFile: () => string): WikilinkHost {
    return {
      isResolved: (target) => resolveLink(target) !== null,
      open: (target) => void openWikilink(target, getFromFile()),
      names: () => allFiles.map((f) => ({ name: wikilinkNameFor(f), detail: relativeLabel(f) })),
    };
  }

  async function openWikilink(target: string, fromFile: string) {
    const existing = resolveLink(target);
    if (existing) {
      await openFile(existing);
      return;
    }
    if (sshEditLocked) {
      sshReconnectDialogOpen = true;
      return;
    }
    // A missing image or other media file is not a note to create
    const newPath = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico|pdf|mp3|mp4|wav|ogg|webm|zip)$/i.test(target.trim())
      ? null
      : newNotePathForWikilink(target, fromFile, workspaceRoot);
    if (!newPath) {
      flashStatus(`Can't create a note for [[${target}]]`);
      return;
    }
    const res = await hostBridge.workspace.createFile(newPath, "");
    if (!res.ok) {
      flashStatus(`Create failed: ${res.error._tag}`);
      return;
    }
    await refreshWorkspaceTree();
    await openFile(res.value.filePath);
    closeDrawerIfCompact();
    flashStatus(`Created ${basename(res.value.filePath)}`);
  }

  function relativeLabel(absPath: string): string {
    if (!workspaceRoot) return absPath;
    const prefix = workspaceRoot.endsWith("/") ? workspaceRoot : `${workspaceRoot}/`;
    return absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath;
  }

  function flashStatus(msg: string) {
    statusNotice = msg;
    setTimeout(() => {
      if (statusNotice === msg) statusNotice = null;
    }, 2800);
  }

  function saveSessionNow() {
    return hostBridge.settings.saveWindowSession({
      windowKey,
      workspaceRoot,
      activeFilePath: activePath,
      tabs: tabs.map((t) => ({
        filePath: t.filePath,
        dirtyContent: t.kind === "text" && t.dirty ? tabText(t, t.doc) : null,
        baseHash: t.kind === "text" ? t.savedHash : null,
        mode: t.mode,
        cursorOffset: t.cursorOffset,
        ...(t.kind === "text" ? { lineEnding: lineEndingToPref(t.lineEnding) } : {}),
      })),
    });
  }

  function scheduleHotExitSave() {
    if (hotExitTimer) clearTimeout(hotExitTimer);
    hotExitTimer = setTimeout(() => void saveSessionNow(), 400);
  }

  async function restoreSession() {
    const sessionRes = await hostBridge.settings.loadWindowSession(windowKey);
    if (sessionRes.ok && sessionRes.value && sessionRes.value.tabs.length > 0) {
      for (const savedTab of sessionRes.value.tabs) {
        await openFile(savedTab.filePath, {
          dirtyOverride: savedTab.dirtyContent,
          baseHashOverride: (savedTab.baseHash as ContentHash | null) ?? null,
          modeOverride: savedTab.mode,
          cursorOffsetOverride: savedTab.cursorOffset,
          lineEndingOverride: prefToLineEnding(savedTab.lineEnding),
          skipHistory: true,
        });
      }
      if (sessionRes.value.activeFilePath) {
        const matched = tabs.find((t) => samePath(t.filePath, sessionRes.value?.activeFilePath));
        if (matched) activateTab(matched.filePath, true, true);
      }
    }
  }

  async function openWorkspaceSelector() {
    paletteOpen = false;
    const res = await hostBridge.windowControls.listKnownWorkspaces();
    knownWorkspaces = res.ok ? res.value : [];
    workspaceSelectorOpen = true;
  }

  async function forgetWorkspace(folderPath: string) {
    // Only drops the list entry; hot-exit buffers for that folder are untouched
    const res = await hostBridge.windowControls.forgetKnownWorkspace(folderPath);
    if (res.ok) knownWorkspaces = knownWorkspaces.filter((w) => w.path !== folderPath);
    else flashStatus(`Forget failed: ${res.error._tag}`);
  }

  async function openWorkspace(target: string | null, newWindow: boolean) {
    workspaceSelectorOpen = false;
    if (
      target === null &&
      hostBridge.connection &&
      connectionState.mode !== "local-saf" &&
      connectionState.mode !== "local"
    ) {
      connectionDialogOpen = true;
      return;
    }
    if (!newWindow && settings.autosave) await saveDirtyTabs();
    if (!newWindow && (target === null || target !== workspaceRoot) && tabs.some((t) => t.dirty)) {
      flashStatus("Unsaved changes: save or close them first, or open in a new window");
      return;
    }
    const folder = target ?? (await hostBridge.windowControls.openFolderDialog());
    if (!folder) return;
    if (!newWindow && folder !== workspaceRoot) {
      // Keep this folder's tabs and cursors for next time it is opened
      if (hotExitTimer) clearTimeout(hotExitTimer);
      await saveSessionNow();
    }
    const res = await hostBridge.windowControls.openWorkspace(folder, newWindow);
    if (!res.ok) {
      flashStatus(
        res.error._tag === "NotFoundError"
          ? `Folder not found: ${folder}`
          : `Could not open ${folder}: ${res.error._tag}`,
      );
      return;
    }
    if (!res.value) return;
    if (hotExitTimer) clearTimeout(hotExitTimer);
    if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
    if (openTabsSyncTimer) {
      clearTimeout(openTabsSyncTimer);
      openTabsSyncTimer = null;
    }
    treeRefreshSeq += 1;
    workspaceEpoch += 1;
    diffRefreshSeq += 1;
    diskCheckSeq.clear();
    tabs = [];
    activePath = null;
    pendingClosePath = null;
    navHistory = EMPTY_NAV_HISTORY;
    mountTabInView(null);
    tree = [];
    allFiles = [];
    expandedDirs = new Set();
    resolveCache = new Map();
    activeDiff = null;
    gitStats = [];
    isGitRepo = false;
    reviewComments = [];
    creatingInDir = null;
    renamingPath = null;
    confirmingTrashPath = null;
    searchResults = [];
    windowKey = res.value.windowKey;
    workspaceRoot = res.value.workspaceRoot;
    windowKeyByHostRoot.set(`${connHostKey(connectionState)}|${workspaceRoot ?? ""}`, windowKey);
    await refreshWorkspaceTree();
    void refreshGitAndReviews();
    await restoreSession();
    // Save now, even with no tabs, so the next launch restores this folder
    if (hotExitTimer) clearTimeout(hotExitTimer);
    await saveSessionNow();
    closeDrawerIfCompact();
    flashStatus(`Opened ${basename(res.value.workspaceRoot)}`);
  }

  async function saveDirtyTabs() {
    for (const t of tabs) {
      if (t.dirty && t.conflictDiskContent === null && !t.deletedOnDisk) {
        await saveTab(t.filePath, false, true);
      }
    }
  }

  // Before the window closes: write dirty files (when autosave is on), then the session.
  // Anything not written (autosave off, conflict, error) stays in hot-exit.
  async function flushBeforeClose() {
    if (!workspaceRoot && tabs.length === 0 && pendingCreateQueue.length > 0) return;
    if (autosaveTimer) clearTimeout(autosaveTimer);
    if (hotExitTimer) clearTimeout(hotExitTimer);
    if (settings.autosave) await saveDirtyTabs();
    await settingsSaveQueue.catch(() => undefined);
    await saveSessionNow();
  }

  function enqueueCreateFilePrompts(requests: readonly PendingCreateFileRequest[]) {
    if (requests.length === 0) return;
    const next = [...pendingCreateQueue];
    for (const req of requests) {
      if (!next.some((item) => samePath(item.filePath, req.filePath))) {
        next.push(req);
      }
    }
    pendingCreateQueue = next;
  }

  async function confirmCreateCliFile() {
    const req = activeCreateRequest;
    if (!req || createFileBusy) return;
    const confirmFn = hostBridge.windowControls.confirmCreateCliFile;
    if (!confirmFn) {
      createFileError = "Creating files from CLI launch is unsupported in this host.";
      return;
    }
    createFileBusy = true;
    createFileError = null;
    try {
      const res = await confirmFn({
        filePath: req.filePath,
        workspaceRoot: req.workspaceRoot,
        isNewWorkspace: req.isNewWorkspace,
      });
      if (!res.ok) {
        createFileError =
          res.error._tag === "ValidationError"
            ? res.error.message
            : res.error._tag === "IoError"
              ? `Could not create file: ${res.error.cause}`
              : res.error._tag === "NotFoundError"
                ? `Workspace folder not found: ${res.error.path}`
                : `Could not create file: ${res.error._tag}`;
        return;
      }

      const wasUnattached = workspaceRoot === null;
      const attachedRoot = res.value.workspaceRoot;
      if (!workspaceRoot || !samePath(workspaceRoot, attachedRoot)) {
        workspaceRoot = attachedRoot;
        windowKey = res.value.windowKey;
        windowKeyByHostRoot.set(`${connHostKey(connectionState)}|${attachedRoot}`, windowKey);
      }

      pendingCreateQueue = pendingCreateQueue.slice(1).map((queued) =>
        samePath(queued.workspaceRoot, attachedRoot)
          ? {
              ...queued,
              workspaceRoot: attachedRoot,
              isNewWorkspace: false,
              closeWindowOnCancel: false,
            }
          : queued,
      );

      void refreshWorkspaceTree();
      void refreshGitAndReviews();
      const opened = await openFile(res.value.filePath, { skipHistory: true });
      if (wasUnattached) {
        await restoreSession();
        if (opened && tabs.some((t) => samePath(t.filePath, opened))) {
          activateTab(opened, false, true);
        }
      }
      flashStatus(`Created ${basename(res.value.filePath)}`);
    } catch (cause) {
      createFileError = cause instanceof Error ? cause.message : String(cause);
    } finally {
      createFileBusy = false;
    }
  }

  async function cancelCreateCliFile() {
    const req = activeCreateRequest;
    if (!req || createFileBusy) return;
    createFileError = null;
    const remaining = pendingCreateQueue.slice(1);
    pendingCreateQueue = remaining;
    if (req.closeWindowOnCancel && remaining.length === 0 && tabs.length === 0 && !workspaceRoot) {
      if (hostBridge.windowControls.dismissPendingLaunch) {
        await hostBridge.windowControls.dismissPendingLaunch();
      } else {
        await hostBridge.windowControls.close();
      }
    }
  }

  function scheduleAutosave() {
    if (sshEditLocked || !settings.autosave) return;
    if (autosaveTimer) clearTimeout(autosaveTimer);
    // Saves every dirty tab, so editing another tab never cancels a pending save
    autosaveTimer = setTimeout(() => void saveDirtyTabs(), settings.autosaveDelayMs);
  }

  function collectAllDirPaths(nodes: readonly FileTreeNode[]): string[] {
    const out: string[] = [];
    const walk = (items: readonly FileTreeNode[]) => {
      for (const node of items) {
        if (node.kind === "directory") {
          out.push(node.path);
          if (node.children) walk(node.children);
        }
      }
    };
    walk(nodes);
    return out;
  }

  function toggleDir(dirPath: string) {
    const next = new Set(expandedDirs);
    if (next.has(dirPath)) next.delete(dirPath);
    else next.add(dirPath);
    expandedDirs = next;
  }

  function expandDir(dirPath: string) {
    if (expandedDirs.has(dirPath)) return;
    const next = new Set(expandedDirs);
    next.add(dirPath);
    expandedDirs = next;
  }

  function expandAllDirs() {
    expandedDirs = new Set(collectAllDirPaths(tree));
  }

  function collapseAllDirs() {
    expandedDirs = new Set();
  }

  let tabWheelLockUntil = 0;
  function handleTabsWheel(event: WheelEvent) {
    if (tabs.length <= 1) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (delta === 0) return;
    event.preventDefault();
    const now = performance.now();
    if (now < tabWheelLockUntil) return;
    tabWheelLockUntil = now + 70;
    const currentIdx = tabs.findIndex((t) => t.filePath === activePath);
    const step = delta > 0 ? 1 : -1;
    const nextIdx =
      currentIdx < 0 ? 0 : (currentIdx + step + tabs.length) % tabs.length;
    const nextTab = tabs[nextIdx];
    if (nextTab) activateTab(nextTab.filePath);
  }

  const SIDEBAR_MIN_PX = 160;
  const SIDEBAR_MAX_PX = 520;
  function startSidebarResize(event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarDragWidth ?? settings.sidebarWidthPx;
    sidebarDragWidth = startWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      const nextWidth = Math.max(
        SIDEBAR_MIN_PX,
        Math.min(SIDEBAR_MAX_PX, Math.round(startWidth + (moveEvent.clientX - startX))),
      );
      sidebarDragWidth = nextWidth;
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      const finalWidth = sidebarDragWidth;
      sidebarDragWidth = null;
      if (finalWidth !== null && finalWidth !== settings.sidebarWidthPx) {
        void updateSettings({ sidebarWidthPx: finalWidth });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function checkTabsOverflow() {
    if (!tabsStripEl) {
      tabsOverflowing = false;
      return;
    }
    tabsOverflowing = tabsStripEl.scrollWidth > tabsStripEl.clientWidth + 2;
    if (!tabsOverflowing) tabOverflowMenuOpen = false;
  }

  $effect(() => {
    const el = tabsStripEl;
    void tabs.length;
    if (!el) return;
    queueMicrotask(checkTabsOverflow);
    const observer = new ResizeObserver(checkTabsOverflow);
    observer.observe(el);
    return () => observer.disconnect();
  });

  $effect(() => {
    const current = activePath;
    if (!current || !tabsStripEl) return;
    queueMicrotask(() => {
      const activeEl = tabsStripEl?.querySelector<HTMLElement>(".tab-pill.active");
      activeEl?.scrollIntoView({ block: "nearest", inline: "nearest" });
      checkTabsOverflow();
    });
  });

  function scheduleGitRefresh(delayMs = 200) {
    if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
    gitRefreshTimer = setTimeout(() => {
      gitRefreshTimer = null;
      void refreshGitStats();
    }, delayMs);
  }

  async function refreshGitStats() {
    const root = workspaceRoot;
    const seq = ++gitRefreshSeq;
    if (!root || !hostBridge.gitDiff) {
      isGitRepo = false;
      gitStats = [];
      return;
    }
    gitLoading = true;
    try {
      const repo = await hostBridge.gitDiff.isGitRepo(root);
      if (seq !== gitRefreshSeq || root !== workspaceRoot) return;
      isGitRepo = repo;
      if (!repo) {
        gitStats = [];
        return;
      }
      const res = await hostBridge.gitDiff.getWorkingTreeStats(root);
      if (seq !== gitRefreshSeq || root !== workspaceRoot) return;
      if (res.ok) gitStats = res.value;
    } finally {
      if (seq === gitRefreshSeq) gitLoading = false;
    }
  }

  async function refreshReviewComments() {
    const root = workspaceRoot;
    if (!root || !hostBridge.reviewStore) {
      reviewComments = [];
      return;
    }
    const res = await hostBridge.reviewStore.listComments(root);
    if (root === workspaceRoot && res.ok) {
      reviewComments = res.value;
    }
  }

  async function refreshGitAndReviews() {
    await Promise.all([refreshGitStats(), refreshReviewComments()]);
  }

  function closeDrawerIfCompact() {
    if (isCompact && settings.sidebarVisible) {
      void updateSettings({ sidebarVisible: false });
    }
  }

  async function openDiffFor(relFilePath: string) {
    if (!workspaceRoot || !hostBridge.gitDiff) return;
    const res = await hostBridge.gitDiff.getFileDiffPair(workspaceRoot, relFilePath);
    if (!res.ok) {
      flashStatus(`Could not load diff: ${res.error._tag}`);
      return;
    }
    activeDiff = {
      filePath: relFilePath,
      original: res.value.original,
      modified: res.value.modified,
      source: "git",
    };
    closeDrawerIfCompact();
  }

  async function refreshActiveDiff() {
    const current = activeDiff;
    if (!current) return;
    const seq = ++diffRefreshSeq;
    const epoch = workspaceEpoch;

    if (current.source === "conflict") {
      const tab = tabs.find(
        (t): t is TextTab =>
          t.kind === "text" &&
          samePath(t.filePath, current.tabFilePath ?? current.filePath),
      );
      if (!tab || tab.conflictDiskContent === null) return;
      const nextMod = tabText(tab, tab.doc);
      if (current.original !== tab.conflictDiskContent || current.modified !== nextMod) {
        activeDiff = {
          ...current,
          original: tab.conflictDiskContent,
          modified: nextMod,
        };
      }
      return;
    }

    if (!workspaceRoot || !hostBridge.gitDiff) return;
    const res = await hostBridge.gitDiff.getFileDiffPair(workspaceRoot, current.filePath);
    if (
      seq !== diffRefreshSeq ||
      epoch !== workspaceEpoch ||
      !activeDiff ||
      activeDiff.source !== "git" ||
      activeDiff.filePath !== current.filePath
    ) {
      return;
    }
    if (!res.ok) return;
    if (
      activeDiff.original !== res.value.original ||
      activeDiff.modified !== res.value.modified
    ) {
      activeDiff = {
        ...activeDiff,
        original: res.value.original,
        modified: res.value.modified,
      };
    }
  }

  async function addReviewComment(input: {
    filePath: string;
    context: "diff" | "file";
    side?: "old" | "new";
    startLine: number;
    endLine: number;
    excerpt: string;
    body: string;
  }) {
    if (!workspaceRoot || !hostBridge.reviewStore) return;
    const res = await hostBridge.reviewStore.addComment(workspaceRoot, input);
    if (!res.ok) {
      flashStatus(`Comment failed: ${res.error._tag}`);
      return;
    }
    reviewComments = [...reviewComments, res.value];
    flashStatus("Added review comment");
  }

  async function toggleReviewStatus(comment: ReviewComment) {
    if (!workspaceRoot || !hostBridge.reviewStore) return;
    const nextStatus = comment.status === "open" ? "resolved" : "open";
    const res = await hostBridge.reviewStore.setStatus(workspaceRoot, comment.id, nextStatus);
    if (!res.ok) {
      flashStatus(`Update failed: ${res.error._tag}`);
      return;
    }
    reviewComments = reviewComments.map((c) => (c.id === comment.id ? res.value : c));
  }

  async function deleteReviewComment(commentId: string) {
    if (!workspaceRoot || !hostBridge.reviewStore) return;
    const res = await hostBridge.reviewStore.deleteComment(workspaceRoot, commentId);
    if (!res.ok) {
      flashStatus(`Delete failed: ${res.error._tag}`);
      return;
    }
    reviewComments = reviewComments.filter((c) => c.id !== commentId);
  }

  async function copyReviewPrompt(filePath?: string) {
    if (!workspaceRoot || !hostBridge.reviewStore) return;
    const res = await hostBridge.reviewStore.exportPrompt(workspaceRoot, filePath);
    if (!res.ok) {
      flashStatus(`Export failed: ${res.error._tag}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(res.value);
      flashStatus("Copied review prompt to clipboard");
    } catch {
      flashStatus("Review prompt ready (clipboard unavailable)");
    }
  }

  async function exportReviewFileAndCopyPath(filePath?: string) {
    if (!workspaceRoot || !hostBridge.reviewStore?.exportReviewFile) return;
    const res = await hostBridge.reviewStore.exportReviewFile(workspaceRoot, filePath);
    if (!res.ok) {
      flashStatus(`Export failed: ${res.error._tag}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(res.value.filePath);
      flashStatus(`Exported review & copied path: ${basename(res.value.filePath)}`);
    } catch {
      flashStatus(`Exported review to ${res.value.filePath}`);
    }
  }

  function startFileReviewComment() {
    const tab = activeTextTab;
    if (!tab || !workspaceRoot || !hostBridge.reviewStore) {
      flashStatus("Open a workspace text file first to add a review comment.");
      return;
    }
    const sel = editorView?.state.selection.main;
    const doc = editorView?.state.doc ?? tab.doc;
    const fromLine = sel ? doc.lineAt(sel.from).number : tab.cursorLine;
    const toLine = sel ? doc.lineAt(sel.to).number : tab.cursorLine;
    const startLine = Math.min(fromLine, toLine);
    const endLine = Math.max(fromLine, toLine);
    const lines: string[] = [];
    for (let ln = startLine; ln <= endLine && ln <= doc.lines; ln += 1) {
      lines.push(doc.line(ln).text);
    }
    fileCommentDraft = {
      filePath: relativeLabel(tab.filePath),
      startLine,
      endLine,
      excerpt: lines.join("\n"),
      body: "",
    };
    queueMicrotask(() => fileCommentInputEl?.focus());
  }

  async function submitFileReviewComment() {
    const draft = fileCommentDraft;
    if (!draft) return;
    const trimmed = draft.body.trim();
    if (!trimmed) return;
    fileCommentDraft = null;
    await addReviewComment({
      filePath: draft.filePath,
      context: "file",
      startLine: draft.startLine,
      endLine: draft.endLine,
      excerpt: draft.excerpt,
      body: trimmed,
    });
  }

  function flattenTree(nodes: readonly FileTreeNode[]): string[] {
    const out: string[] = [];
    const walk = (items: readonly FileTreeNode[]) => {
      for (const node of items) {
        if (node.kind === "file") out.push(node.path);
        else if (node.children) walk(node.children);
      }
    };
    walk(nodes);
    return out;
  }

  function scheduleTreeRefresh(delayMs = 120) {
    if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
    treeRefreshTimer = setTimeout(() => {
      treeRefreshTimer = null;
      void refreshWorkspaceTree();
    }, delayMs);
  }

  async function refreshWorkspaceTree() {
    const seq = ++treeRefreshSeq;
    const targetRoot = workspaceRoot;
    if (!targetRoot) {
      tree = [];
      allFiles = [];
      resolveCache = new Map();
      return;
    }
    const treeRes = await hostBridge.workspace.listTree(targetRoot);
    // Discard stale results if another refresh started or the workspace switched while walking disk.
    if (seq !== treeRefreshSeq || targetRoot !== workspaceRoot) return;
    if (treeRes.ok) {
      tree = treeRes.value;
      allFiles = flattenTree(treeRes.value);
    } else {
      tree = [];
      allFiles = [];
      flashStatus(`Could not read folder: ${treeRes.error._tag}`);
    }
    resolveCache = new Map();
    if (editorView) refreshWikilinks(editorView);
    backlinksVersion += 1;
  }

  function mountTabInView(tab: OpenTab | null, scrollToCursor = false) {
    if (!editorHostEl) return;
    if (!tab || tab.kind !== "text") {
      if (!tab) {
        editorView?.destroy();
        editorView = null;
      }
      return;
    }
    if (!editorView) {
      editorView = new EditorView({
        state: tab.managed.state,
        parent: editorHostEl,
      });
    } else {
      editorView.setState(tab.managed.state);
    }
    reconfigureReadOnly(editorView, tab.managed, sshEditLocked);

    const view = editorView;
    const head = view.state.selection.main.head;
    const targetScrollTop = scrollToCursor ? 0 : (tab.scrollTop ?? 0);
    const targetScrollLeft = scrollToCursor ? 0 : (tab.scrollLeft ?? 0);
    // Reset scroll immediately so a newly opened tab never inherits the previous tab's scroll offset.
    view.scrollDOM.scrollTop = targetScrollTop;
    view.scrollDOM.scrollLeft = targetScrollLeft;

    requestAnimationFrame(() => {
      if (activePath !== tab.filePath || editorView !== view) return;
      if (scrollToCursor && head > 0) {
        view.dispatch({
          effects: EditorView.scrollIntoView(head, { y: "center" }),
        });
      } else {
        view.scrollDOM.scrollTop = targetScrollTop;
        view.scrollDOM.scrollLeft = targetScrollLeft;
      }
      if (
        !isTouch &&
        !sshEditLocked &&
        !sshReconnectDialogOpen &&
        !paletteOpen &&
        !activeCreateRequest &&
        !creatingInDir &&
        !renamingPath &&
        !activeDiff &&
        !fileCommentDraft &&
        !(tab.isSvg && tab.svgPreview)
      ) {
        view.focus();
      }
    });
  }

  // Text.toString() always joins with "\n"; the state's lineBreak keeps a CRLF file CRLF.
  const tabText = (tab: TextTab, doc: Text) => doc.sliceString(0, doc.length, tab.managed.state.lineBreak);

  /** Every tab state goes through here, so change and cursor tracking is always attached. */
  function buildTabState(
    tabId: string,
    initialFilePath: string,
    doc: string,
    mode: EditorMode,
    cursorOffset: number,
    preferredLineEnding?: LineEnding,
  ) {
    const currentFilePath = () => tabs.find((t) => t.id === tabId)?.filePath ?? initialFilePath;
    return createManagedEditorState({
      filePath: initialFilePath,
      doc,
      mode,
      vimEnabled: settings.vimEnabled,
      readOnly: sshEditLocked,
      wordWrap: settings.wordWrap,
      touchMode: isTouch,
      themeMode: palette?.mode ?? "dark",
      defaultLineEnding,
      preferredLineEnding: preferredLineEnding ?? preferredLineEndingFor(initialFilePath),
      initialCursorOffset: cursorOffset, // clamped by editor-core against the split doc
      wikilinks: wikilinkHostFor(currentFilePath),
      resolveAsset: (rel) => hostBridge.workspace.resolveAssetUrl(currentFilePath(), rel),
      onOpenLink: (href) => void openDocumentLink(href, currentFilePath()),
      onDocChange: (nextDoc) => {
        const target = tabs.find((t): t is TextTab => t.kind === "text" && t.id === tabId);
        if (!target) return;
        if (editorView && samePath(activePath, target.filePath)) {
          target.managed = { ...target.managed, state: editorView.state };
        }
        target.doc = nextDoc;
        if (
          target.rawLineEnding === "mixed" ||
          target.rawLineEnding === "none" ||
          (target.savedLineEnding === "mixed" && !target.lineEndingNormalized) ||
          nextDoc.lines === 1
        ) {
          target.rawLineEnding = detectDocumentLineEnding(nextDoc, target.lineEnding);
        }
        // Exact comparison against savedDoc and line-ending state ensures undoing all edits clears dirty
        target.dirty = computeTabDirty(target, nextDoc);
        if (suppressAutoSchedule === 0) {
          scheduleHotExitSave();
          if (target.dirty) scheduleAutosave();
        }
      },
      onCursorChange: ({ line, col, offset }) => {
        const target = tabs.find((t) => t.id === tabId);
        if (!target) return;
        target.cursorLine = line;
        target.cursorCol = col;
        target.cursorOffset = offset;
        scheduleHotExitSave();
      },
    });
  }

  /** Replaces a tab's text with disk content and marks it clean, active or not. */
  async function reloadTabFromDisk(
    tab: TextTab,
    content: string,
    opts?: { forceIfDirty?: boolean; isCurrent?: () => boolean },
  ): Promise<boolean> {
    const isActive = samePath(activePath, tab.filePath) && editorView !== null;
    const preferred = preferredLineEndingFor(tab.filePath);
    const nextSavedLineEnding = detectRawLineEnding(content);
    if (isActive && editorView) {
      const prevSavedDoc = tab.savedDoc;
      const prevRawLineEnding = tab.rawLineEnding;
      const prevSavedLineEnding = tab.savedLineEnding;
      const prevNormalized = tab.lineEndingNormalized;
      // Set first: the reload's own doc change compares against it, so it never looks dirty
      tab.savedDoc = textOf(content, defaultLineEnding, preferred);
      tab.rawLineEnding = nextSavedLineEnding;
      tab.savedLineEnding = nextSavedLineEnding;
      tab.lineEndingNormalized = false;
      if (applyExternalReload(editorView, content, defaultLineEnding, preferred)) {
        tab.managed = { ...tab.managed, state: editorView.state };
        tab.savedDoc = tab.doc = editorView.state.doc;
        tab.lineEnding = getStateLineEnding(editorView.state);
        tab.dirty = false;
        scheduleHotExitSave();
        return true;
      }
      tab.savedDoc = prevSavedDoc;
      tab.rawLineEnding = prevRawLineEnding;
      tab.savedLineEnding = prevSavedLineEnding;
      tab.lineEndingNormalized = prevNormalized;
    }

    if (isActive && editorView && !(tab.isSvg && tab.svgPreview)) {
      tab.scrollTop = editorView.scrollDOM.scrollTop;
      tab.scrollLeft = editorView.scrollDOM.scrollLeft;
    }

    const nextManaged = await buildTabState(
      tab.id,
      tab.filePath,
      content,
      tab.mode,
      tab.cursorOffset,
      preferred,
    );
    if (!tabs.includes(tab) || (opts?.isCurrent && !opts.isCurrent())) {
      return false;
    }
    if (!opts?.forceIfDirty && tab.dirty) {
      tab.conflictDiskContent = content;
      return false;
    }

    tab.managed = nextManaged;
    tab.savedDoc = tab.doc = nextManaged.state.doc;
    tab.lineEnding = getStateLineEnding(nextManaged.state);
    tab.rawLineEnding = nextSavedLineEnding;
    tab.savedLineEnding = nextSavedLineEnding;
    tab.lineEndingNormalized = false;
    tab.dirty = false;
    const head = nextManaged.state.selection.main.head;
    const lineInfo = nextManaged.state.doc.lineAt(head);
    tab.cursorLine = lineInfo.number;
    tab.cursorCol = head - lineInfo.from + 1;
    tab.cursorOffset = head;

    if (samePath(activePath, tab.filePath)) {
      mountTabInView(tab);
    }
    scheduleHotExitSave();
    return true;
  }

  async function openFile(
    filePath: string,
    opts?: {
      dirtyOverride?: string | null;
      baseHashOverride?: ContentHash | null;
      modeOverride?: EditorMode;
      cursorOffsetOverride?: number;
      lineEndingOverride?: LineEnding;
      jumpLine?: number;
      jumpCol?: number;
      jumpFragment?: string;
      skipHistory?: boolean;
    },
  ): Promise<string | null> {
    const existing = tabs.find((t) => samePath(t.filePath, filePath));
    if (existing) {
      let targetLine = opts?.jumpLine;
      if (!targetLine && opts?.jumpFragment && existing.kind === "text") {
        targetLine =
          findHeadingLineInText(tabText(existing, existing.doc), opts.jumpFragment) ?? undefined;
        if (!targetLine) {
          flashStatus(`Section not found: #${opts.jumpFragment}`);
        }
      }
      if (!opts?.skipHistory && (!samePath(activePath, existing.filePath) || targetLine !== undefined)) {
        recordNavigationOrigin({ filePath: existing.filePath, line: targetLine });
      }
      activateTab(existing.filePath, false, true);
      if (existing.kind === "text" && targetLine && editorView) {
        jumpToLine(editorView, targetLine, opts?.jumpCol ?? 1);
      }
      return existing.filePath;
    }

    if (isRasterImageFile(filePath)) {
      if (!opts?.skipHistory && activePath && !samePath(activePath, filePath)) {
        recordNavigationOrigin({ filePath });
      }
      const imageTab: ImageTab = {
        id: createTabId(),
        kind: "image",
        filePath,
        name: basename(filePath),
        imageUrl: hostBridge.workspace.resolveAssetUrl(filePath, basename(filePath)),
        imageSignature: null,
        dirty: false,
        mode: "reading",
        cursorLine: 1,
        cursorCol: 1,
        cursorOffset: 0,
        externallyUpdatedAt: null,
        conflictDiskContent: null,
        deletedOnDisk: false,
      };
      tabs = [...tabs, imageTab];
      activateTab(filePath, false, true);
      void probeImageSignature(imageTab);
      scheduleHotExitSave();
      return filePath;
    }

    const snapRes = await hostBridge.workspace.readFile(filePath);
    if (!snapRes.ok) {
      flashStatus(`Could not open ${basename(filePath)}: ${snapRes.error._tag}`);
      return null;
    }

    const canonicalPath = snapRes.value.filePath;
    const existingCanonical = tabs.find((t) => samePath(t.filePath, canonicalPath));
    if (existingCanonical) {
      let targetLine = opts?.jumpLine;
      if (!targetLine && opts?.jumpFragment && existingCanonical.kind === "text") {
        targetLine =
          findHeadingLineInText(
            tabText(existingCanonical, existingCanonical.doc),
            opts.jumpFragment,
          ) ?? undefined;
        if (!targetLine) {
          flashStatus(`Section not found: #${opts.jumpFragment}`);
        }
      }
      if (
        !opts?.skipHistory &&
        (!samePath(activePath, existingCanonical.filePath) || targetLine !== undefined)
      ) {
        recordNavigationOrigin({ filePath: existingCanonical.filePath, line: targetLine });
      }
      activateTab(existingCanonical.filePath, false, true);
      if (existingCanonical.kind === "text" && targetLine && editorView) {
        jumpToLine(editorView, targetLine, opts?.jumpCol ?? 1);
      }
      return existingCanonical.filePath;
    }

    const diskContent = snapRes.value.content;
    // Non-image binary files (PDFs, archives, executables) decode to junk text; never open them as text
    if (diskContent.includes("\u0000")) {
      flashStatus(`${basename(canonicalPath)} is not a text file`);
      return null;
    }
    const savedLineEnding = detectRawLineEnding(diskContent);
    const preferredLineEnding = opts?.lineEndingOverride ?? preferredLineEndingFor(canonicalPath);
    const hasDirtyOverride = opts?.dirtyOverride !== undefined && opts?.dirtyOverride !== null;
    const initialDoc = opts?.dirtyOverride ?? diskContent;
    const isSvg = isSvgFile(canonicalPath);
    const tabMode: EditorMode = isSvg ? "raw" : (opts?.modeOverride ?? settings.defaultMode);
    const initialOffset = Math.max(
      0,
      Math.min(opts?.cursorOffsetOverride ?? 0, initialDoc.length),
    );

    const tabId = createTabId();
    const managed = await buildTabState(
      tabId,
      canonicalPath,
      initialDoc,
      tabMode,
      initialOffset,
      preferredLineEnding,
    );
    const activeLineEnding = getStateLineEnding(managed.state);
    const savedDoc = hasDirtyOverride
      ? textOf(diskContent, defaultLineEnding, preferredLineEnding)
      : managed.state.doc;
    const initialRawLineEnding = hasDirtyOverride
      ? detectRawLineEnding(initialDoc)
      : savedLineEnding;
    const lineEndingNormalized =
      hasDirtyOverride &&
      ((savedLineEnding === "mixed" && initialRawLineEnding !== "mixed") ||
        (savedLineEnding === "none" && initialDoc === diskContent) ||
        ((savedLineEnding === "\n" || savedLineEnding === "\r\n") &&
          activeLineEnding !== savedLineEnding));

    const head = managed.state.selection.main.head;
    const initialLineInfo = managed.state.doc.lineAt(head);
    const newTab: TextTab = {
      id: tabId,
      kind: "text",
      filePath: canonicalPath,
      name: basename(canonicalPath),
      managed,
      savedHash: hasDirtyOverride
        ? (opts?.baseHashOverride ?? snapRes.value.hash)
        : snapRes.value.hash,
      savedDoc,
      doc: managed.state.doc,
      dirty: false,
      lineEnding: activeLineEnding,
      rawLineEnding: initialRawLineEnding,
      savedLineEnding,
      lineEndingNormalized,
      mode: tabMode,
      isSvg,
      svgPreview: isSvg,
      scrollTop: null,
      scrollLeft: null,
      cursorLine: initialLineInfo.number,
      cursorCol: head - initialLineInfo.from + 1,
      cursorOffset: head,
      externallyUpdatedAt: null,
      conflictDiskContent: null,
      deletedOnDisk: false,
    };
    newTab.dirty = computeTabDirty(newTab, newTab.doc);

    let targetLine = opts?.jumpLine;
    if (!targetLine && opts?.jumpFragment) {
      targetLine = findHeadingLineInText(initialDoc, opts.jumpFragment) ?? undefined;
      if (!targetLine) {
        flashStatus(`Section not found: #${opts.jumpFragment}`);
      }
    }
    if (!opts?.skipHistory && activePath && !samePath(activePath, canonicalPath)) {
      recordNavigationOrigin({ filePath: canonicalPath, line: targetLine });
    }

    tabs = [...tabs, newTab];
    activateTab(canonicalPath, head > 0, true);
    if (targetLine && editorView) {
      jumpToLine(editorView, targetLine, opts?.jumpCol ?? 1);
    }
    scheduleHotExitSave();
    return canonicalPath;
  }

  function activateTab(filePath: string, scrollToCursor = false, skipHistory = false) {
    activeDiff = null;
    if (!skipHistory && activePath && activePath !== filePath) {
      recordNavigationOrigin({ filePath });
    }
    if (activePath && editorView) {
      const prev = tabs.find((t) => t.filePath === activePath);
      if (prev && prev.kind === "text") {
        prev.managed = { ...prev.managed, state: editorView.state };
        if (!(prev.isSvg && prev.svgPreview)) {
          prev.scrollTop = editorView.scrollDOM.scrollTop;
          prev.scrollLeft = editorView.scrollDOM.scrollLeft;
        }
      }
    }
    activePath = filePath;
    const next = tabs.find((t) => t.filePath === filePath) ?? null;
    mountTabInView(next, scrollToCursor);
    if (next && next.kind === "text" && editorView) {
      reconfigureWordWrap(editorView, next.managed, settings.wordWrap);
      reconfigureVim(editorView, next.managed, settings.vimEnabled);
      if (palette) reconfigureThemeMode(editorView, next.managed, palette.mode);
    }
    scheduleHotExitSave();
  }

  async function closeTab(filePath: string, opts?: { force?: boolean }) {
    const idx = tabs.findIndex((t) => samePath(t.filePath, filePath));
    if (idx < 0) return;
    const targetTab = tabs[idx];
    if (!targetTab) return;
    if (!opts?.force && targetTab.dirty) {
      if (!samePath(activePath, targetTab.filePath) || activeDiff) {
        activateTab(targetTab.filePath, false, true);
      }
      pendingClosePath = targetTab.filePath;
      return;
    }
    if (pendingClosePath && samePath(pendingClosePath, targetTab.filePath)) {
      pendingClosePath = null;
    }
    const nextTabs = tabs.filter((t) => t.id !== targetTab.id);
    tabs = nextTabs;
    if (samePath(activePath, targetTab.filePath)) {
      const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
      activePath = fallback?.filePath ?? null;
      mountTabInView(fallback);
    }
    scheduleHotExitSave();
  }

  async function saveAndClosePendingTab() {
    const target = pendingCloseTab;
    if (!target) return;
    if (target.kind === "text") {
      await saveTab(target.filePath, target.deletedOnDisk);
      if (target.conflictDiskContent !== null) {
        pendingClosePath = null;
        return;
      }
      if (target.dirty) return;
    }
    pendingClosePath = null;
    await closeTab(target.filePath, { force: true });
  }

  async function saveTab(filePath: string, forceOverwrite = false, quiet = false) {
    if (sshEditLocked) {
      if (!quiet) sshReconnectDialogOpen = true;
      return;
    }
    const tab = tabs.find((t): t is TextTab => t.kind === "text" && samePath(t.filePath, filePath));
    if (!tab) return;
    const expectedHash = forceOverwrite ? null : tab.savedHash;
    const isActiveView = samePath(activePath, tab.filePath) && editorView !== null;
    const currentState = isActiveView && editorView ? editorView.state : tab.managed.state;
    const eolSpec = buildEnsureTrailingNewlineTransaction(currentState);
    if (eolSpec) {
      if (isActiveView && editorView) {
        suppressAutoSchedule += 1;
        try {
          editorView.dispatch(eolSpec);
        } finally {
          suppressAutoSchedule -= 1;
        }
      } else {
        const nextState = currentState.update(eolSpec).state;
        tab.managed = { ...tab.managed, state: nextState };
        tab.doc = nextState.doc;
        tab.rawLineEnding = detectDocumentLineEnding(nextState.doc, tab.lineEnding);
        tab.dirty = computeTabDirty(tab, tab.doc);
      }
    }
    const doc = tab.doc;
    const savedEnding = tab.lineEnding;
    const writtenText = tabText(tab, doc);
    const res = await hostBridge.workspace.writeFile(tab.filePath, writtenText, expectedHash);
    if (res.ok) {
      tab.savedHash = res.value.hash;
      tab.savedDoc = doc;
      const writtenRawLineEnding: RawLineEndingState =
        doc.length === 0 ? "none" : detectRawLineEnding(writtenText);
      tab.savedLineEnding = writtenRawLineEnding;
      tab.rawLineEnding =
        tab.doc === doc && tab.lineEnding === savedEnding
          ? writtenRawLineEnding
          : detectDocumentLineEnding(tab.doc, tab.lineEnding);
      if (tab.lineEnding === savedEnding) {
        tab.lineEndingNormalized = false;
      }
      // Edits typed while the write was in flight stay dirty.
      tab.dirty = computeTabDirty(tab, tab.doc);
      tab.conflictDiskContent = null;
      tab.deletedOnDisk = false;
      if (!quiet) flashStatus(`Saved ${tab.name}`);
      backlinksVersion += 1;
      if (!allFiles.some((f) => samePath(f, tab.filePath))) {
        scheduleTreeRefresh();
      }
      if (activeDiff && matchesWorkspaceFile(workspaceRoot, activeDiff.filePath, tab.filePath)) {
        void refreshActiveDiff();
      }
      scheduleGitRefresh();
      scheduleHotExitSave();
      return;
    }
    if (res.error._tag === "ConflictError") {
      tab.deletedOnDisk = false;
      tab.conflictDiskContent = res.error.diskContent ?? "";
      flashStatus(`Conflict detected on ${tab.name}`);
      return;
    }
    flashStatus(`Save failed: ${res.error._tag}`);
  }

  function markTabDeletedOnDisk(tab: OpenTab) {
    const wasDeleted = tab.deletedOnDisk;
    tab.deletedOnDisk = true;
    if (tab.kind === "text") {
      tab.savedHash = null;
      tab.conflictDiskContent = null;
    }
    if (!wasDeleted) {
      flashStatus(`${tab.name} was deleted on disk`);
    }
  }

  function handleExternalDiskDelete(filePath: string) {
    const tab = tabs.find((t) => samePath(t.filePath, filePath));
    if (!tab) return;
    markTabDeletedOnDisk(tab);
  }

  function imageSignatureFor(stat: { size: number; mtimeMs: number; ino?: number }): string {
    return `${stat.size}-${stat.mtimeMs}-${stat.ino ?? 0}`;
  }

  async function probeImageSignature(tab: ImageTab) {
    if (!hostBridge.workspace.statFile) return;
    const res = await hostBridge.workspace.statFile(tab.filePath);
    if (!tabs.includes(tab)) return;
    if (!res.ok) {
      if (res.error._tag === "NotFoundError") {
        markTabDeletedOnDisk(tab);
      }
      return;
    }
    tab.imageSignature = imageSignatureFor(res.value);
    tab.deletedOnDisk = false;
  }

  async function refreshImageTab(tab: ImageTab, forceReload: boolean) {
    const base = hostBridge.workspace.resolveAssetUrl(tab.filePath, basename(tab.filePath));
    const wasDeleted = tab.deletedOnDisk;
    let nextSig: string | null = tab.imageSignature;

    if (hostBridge.workspace.statFile) {
      const res = await hostBridge.workspace.statFile(tab.filePath);
      if (!tabs.includes(tab)) return;
      if (!res.ok) {
        if (res.error._tag === "NotFoundError") {
          markTabDeletedOnDisk(tab);
          return;
        }
        if (!forceReload) return;
      } else {
        nextSig = imageSignatureFor(res.value);
        if (!forceReload && !wasDeleted) {
          if (tab.imageSignature === null) {
            tab.imageSignature = nextSig;
            return;
          }
          if (nextSig === tab.imageSignature) {
            return;
          }
        }
      }
    } else if (!forceReload) {
      return;
    }

    tab.imageSignature = nextSig;
    tab.deletedOnDisk = false;
    tab.imageUrl = `${base}${base.includes("?") ? "&" : "?"}v=${Date.now()}-${++imageReloadSeq}`;
    const updatedAt = Date.now();
    tab.externallyUpdatedAt = updatedAt;
    flashStatus(`Reloaded ${tab.name} from disk`);
    setTimeout(() => {
      if (tab.externallyUpdatedAt === updatedAt) {
        tab.externallyUpdatedAt = null;
      }
    }, 4200);
  }

  async function handleExternalDiskChange(
    filePath: string,
    opts?: { forceImageReload?: boolean },
  ) {
    const tab = tabs.find((t) => samePath(t.filePath, filePath));
    if (!tab) return;
    if (tab.kind === "image") {
      await refreshImageTab(tab, Boolean(opts?.forceImageReload));
      return;
    }

    const normKey = normalizePath(tab.filePath);
    const seq = (diskCheckSeq.get(normKey) ?? 0) + 1;
    diskCheckSeq.set(normKey, seq);
    const epoch = workspaceEpoch;

    const snapRes = await hostBridge.workspace.readFile(tab.filePath);
    if (epoch !== workspaceEpoch || diskCheckSeq.get(normKey) !== seq || !tabs.includes(tab)) {
      return;
    }
    if (!snapRes.ok) {
      if (snapRes.error._tag === "NotFoundError") {
        markTabDeletedOnDisk(tab);
      }
      return;
    }
    if (snapRes.value.content.includes("\u0000")) {
      flashStatus(`${tab.name} is now a binary file`);
      return;
    }
    if (snapRes.value.hash === tab.savedHash) {
      tab.deletedOnDisk = false;
      tab.conflictDiskContent = null;
      return;
    }

    if (!tab.dirty) {
      const applied = await reloadTabFromDisk(tab, snapRes.value.content, {
        forceIfDirty: false,
        isCurrent: () => epoch === workspaceEpoch && diskCheckSeq.get(normKey) === seq,
      });
      if (!applied) return;
      tab.savedHash = snapRes.value.hash;
      tab.deletedOnDisk = false;
      tab.conflictDiskContent = null;
      const updatedAt = Date.now();
      tab.externallyUpdatedAt = updatedAt;
      flashStatus(`Reloaded ${tab.name} from disk`);
      setTimeout(() => {
        if (tab.externallyUpdatedAt === updatedAt) {
          tab.externallyUpdatedAt = null;
        }
      }, 4200);
    } else {
      tab.deletedOnDisk = false;
      if (snapRes.value.content === tabText(tab, tab.doc)) {
        tab.savedHash = snapRes.value.hash;
        tab.savedDoc = tab.doc;
        const diskLineEnding = detectRawLineEnding(snapRes.value.content);
        tab.savedLineEnding = diskLineEnding;
        tab.rawLineEnding = diskLineEnding;
        tab.lineEndingNormalized = false;
        tab.dirty = false;
        tab.conflictDiskContent = null;
        scheduleHotExitSave();
      } else {
        tab.conflictDiskContent = snapRes.value.content;
        if (activeDiff?.source === "conflict" && samePath(activeDiff.tabFilePath, tab.filePath)) {
          activeDiff = {
            ...activeDiff,
            original: snapRes.value.content,
            modified: tabText(tab, tab.doc),
          };
        }
      }
    }
  }

  function scheduleOpenTabsSync(delayMs = 150) {
    if (openTabsSyncTimer) clearTimeout(openTabsSyncTimer);
    openTabsSyncTimer = setTimeout(() => {
      openTabsSyncTimer = null;
      void syncOpenTabsFromDisk();
    }, delayMs);
  }

  async function syncOpenTabsFromDisk() {
    const snapshotTabs = [...tabs];
    await Promise.all(
      snapshotTabs.map((t) => handleExternalDiskChange(t.filePath, { forceImageReload: false })),
    );
    if (activeDiff) {
      await refreshActiveDiff();
    }
  }

  async function reloadConflictedTab(tab: TextTab) {
    if (tab.conflictDiskContent === null) return;
    const fallbackDiskText = tab.conflictDiskContent;
    const freshRes = await hostBridge.workspace.readFile(tab.filePath);
    if (!tabs.includes(tab)) return;
    if (freshRes.ok) {
      tab.conflictDiskContent = null;
      tab.deletedOnDisk = false;
      tab.savedHash = freshRes.value.hash;
      await reloadTabFromDisk(tab, freshRes.value.content, { forceIfDirty: true });
      flashStatus(`Reloaded ${tab.name} from disk`);
    } else if (freshRes.error._tag === "NotFoundError") {
      markTabDeletedOnDisk(tab);
    } else {
      tab.conflictDiskContent = null;
      await reloadTabFromDisk(tab, fallbackDiskText, { forceIfDirty: true });
      flashStatus(`Reloaded ${tab.name} from disk`);
    }
  }

  async function keepMineOnConflict(tab: TextTab) {
    tab.conflictDiskContent = null;
    await saveTab(tab.filePath, true);
  }

  function setActiveMode(mode: EditorMode) {
    const tab = activeTextTab;
    if (!tab || !tab.managed.isMarkdown) return;
    tab.mode = mode;
    if (editorView) {
      reconfigureMode(editorView, tab.managed, mode);
    }
    scheduleHotExitSave();
  }

  function setSvgPreview(preview: boolean) {
    const tab = activeTextTab;
    if (!tab || !tab.isSvg) return;
    if (tab.svgPreview === preview) return;
    if (!tab.svgPreview && editorView) {
      tab.scrollTop = editorView.scrollDOM.scrollTop;
      tab.scrollLeft = editorView.scrollDOM.scrollLeft;
    }
    tab.svgPreview = preview;
    if (!preview) {
      queueMicrotask(() => {
        if (editorView) {
          editorView.scrollDOM.scrollTop = tab.scrollTop ?? 0;
          editorView.scrollDOM.scrollLeft = tab.scrollLeft ?? 0;
          if (!sshEditLocked && !sshReconnectDialogOpen) {
            editorView.focus();
          }
        }
      });
    }
  }

  function cycleMode() {
    const tab = activeTextTab;
    if (!tab) return;
    if (tab.isSvg) {
      setSvgPreview(!tab.svgPreview);
      return;
    }
    if (!tab.managed.isMarkdown) return;
    const order: EditorMode[] = ["wysiwyg", "raw", "reading"];
    const next = order[(order.indexOf(tab.mode) + 1) % order.length] ?? "wysiwyg";
    setActiveMode(next);
  }

  function normalizeActiveLineEnding(target: LineEnding) {
    if (sshEditLocked) {
      sshReconnectDialogOpen = true;
      return;
    }
    const tab = activeTextTab;
    if (!tab) return;
    const isActiveView = samePath(activePath, tab.filePath) && editorView !== null;
    if (isActiveView && editorView) {
      suppressAutoSchedule += 1;
      try {
        reconfigureLineEnding(editorView, tab.managed, target);
        tab.managed = { ...tab.managed, state: editorView.state };
        tab.doc = editorView.state.doc;
      } finally {
        suppressAutoSchedule -= 1;
      }
    } else {
      const spec = buildNormalizeLineEndingsTransaction(tab.managed.state, tab.managed, target);
      const nextState = tab.managed.state.update(spec).state;
      tab.managed = { ...tab.managed, state: nextState };
      tab.doc = nextState.doc;
      const head = nextState.selection.main.head;
      const lineInfo = nextState.doc.lineAt(head);
      tab.cursorLine = lineInfo.number;
      tab.cursorCol = head - lineInfo.from + 1;
      tab.cursorOffset = head;
    }
    tab.lineEnding = target;
    tab.rawLineEnding = tab.doc.lines > 1 ? target : "none";
    tab.lineEndingNormalized = true;
    tab.dirty = computeTabDirty(tab, tab.doc);
    void rememberFileLineEnding(tab.filePath, target);
    scheduleHotExitSave();
    if (tab.dirty) scheduleAutosave();
    flashStatus(
      target === "\r\n"
        ? `Normalized ${tab.name} to Windows (CRLF)`
        : `Normalized ${tab.name} to Linux (LF)`,
    );
  }

  async function updateSettings(patch: Partial<EditorSettings>) {
    const next: EditorSettings = JSON.parse(
      JSON.stringify({ ...$state.snapshot(settings), ...patch }),
    ) as EditorSettings;
    settings = next;
    // Apply live editor and typography updates synchronously before async IPC/disk writes.
    if (patch.vimEnabled !== undefined && editorView && activeTextTab) {
      reconfigureVim(editorView, activeTextTab.managed, next.vimEnabled);
    }
    if (patch.wordWrap !== undefined && editorView && activeTextTab) {
      reconfigureWordWrap(editorView, activeTextTab.managed, next.wordWrap);
    }
    if (patch.fontSizePx !== undefined && palette) {
      applyPaletteToDocument(palette, next.fontSizePx);
    }
    const myThemeSeq =
      patch.theme !== undefined || patch.fontSizePx !== undefined ? ++themeUpdateSeq : 0;
    const persist = settingsSaveQueue
      .catch(() => undefined)
      .then(() => hostBridge.settings.saveSettings(next));
    settingsSaveQueue = persist;
    await persist;
    if (myThemeSeq > 0) {
      const nextPalette = await hostBridge.theme.getActivePalette();
      if (myThemeSeq !== themeUpdateSeq) return;
      palette = nextPalette;
      applyPaletteToDocument(nextPalette, settings.fontSizePx);
      if (editorView && activeTextTab) {
        reconfigureThemeMode(editorView, activeTextTab.managed, nextPalette.mode);
      }
    }
  }

  let createSubmitted = false;

  function startCreateFileIn(dirPath: string | null) {
    if (sshEditLocked) {
      sshReconnectDialogOpen = true;
      return;
    }
    if (!dirPath) {
      flashStatus("Open a folder first to create files.");
      return;
    }
    if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
    sidebarTab = "files";
    renamingPath = null;
    confirmingTrashPath = null;
    createSubmitted = false;
    creatingInDir = dirPath;
  }

  async function submitCreateFile(dirPath: string, relativeName: string) {
    if (sshEditLocked) {
      creatingInDir = null;
      sshReconnectDialogOpen = true;
      return;
    }
    if (createSubmitted) return;
    createSubmitted = true;
    creatingInDir = null;
    const trimmed = relativeName.trim();
    if (!trimmed) return;
    const full = joinPath(dirPath, trimmed);
    const res = await hostBridge.workspace.createFile(full, "");
    if (!res.ok) {
      flashStatus(`Create failed: ${res.error._tag}`);
      return;
    }
    await refreshWorkspaceTree();
    await openFile(res.value.filePath);
    closeDrawerIfCompact();
    flashStatus(`Created ${basename(res.value.filePath)}`);
  }

  function isSameOrDescendantPath(filePath: string, targetPath: string): boolean {
    if (samePath(filePath, targetPath)) return true;
    const normFile = normalizePath(filePath);
    const normTarget = normalizePath(targetPath).replace(/\/+$/, "");
    return normTarget.length > 0 && normFile.startsWith(`${normTarget}/`);
  }

  function remapRenamedPath(filePath: string, oldTarget: string, newTarget: string): string | null {
    if (samePath(filePath, oldTarget)) return newTarget;
    const normFile = normalizePath(filePath);
    const normOld = normalizePath(oldTarget).replace(/\/+$/, "");
    const prefix = `${normOld}/`;
    if (!normOld || !normFile.startsWith(prefix)) return null;
    const normNew = normalizePath(newTarget).replace(/\/+$/, "");
    return `${normNew}/${normFile.slice(prefix.length)}`;
  }

  async function submitRenameNode(node: FileTreeNode, newName: string) {
    renamingPath = null;
    if (sshEditLocked) {
      sshReconnectDialogOpen = true;
      return;
    }
    const trimmed = newName.trim();
    if (!trimmed || trimmed === node.name) return;
    const nextAbs = joinPath(dirname(node.path), trimmed);
    const res = await hostBridge.workspace.renamePath(node.path, nextAbs);
    if (!res.ok) {
      flashStatus(
        res.error._tag === "ConflictError"
          ? `Rename failed: "${trimmed}" already exists`
          : `Rename failed: ${res.error._tag}`,
      );
      return;
    }
    let remappedAnyTab = false;
    let nextFileLineEndings: Record<string, LineEndingPreference> | null = null;
    for (const open of tabs) {
      const nextFilePath = remapRenamedPath(open.filePath, node.path, res.value.path);
      if (!nextFilePath) continue;
      remappedAnyTab = true;
      const prevFilePath = open.filePath;
      const existingEndings: Record<string, LineEndingPreference> =
        nextFileLineEndings ?? settings.fileLineEndings ?? {};
      const prevNorm = normalizePath(prevFilePath);
      const prevPref = existingEndings[prevNorm] ?? existingEndings[prevFilePath];
      if (prevPref !== undefined) {
        const updatedEndings: Record<string, LineEndingPreference> = { ...existingEndings };
        delete updatedEndings[prevFilePath];
        delete updatedEndings[prevNorm];
        updatedEndings[normalizePath(nextFilePath)] = prevPref;
        nextFileLineEndings = updatedEndings;
      }
      if (open.kind === "text" && editorView && samePath(activePath, prevFilePath)) {
        open.managed = { ...open.managed, state: editorView.state };
      }
      open.filePath = nextFilePath;
      open.name = basename(nextFilePath);
      if (samePath(activePath, prevFilePath)) activePath = nextFilePath;
      if (samePath(pendingClosePath, prevFilePath)) pendingClosePath = nextFilePath;
      if (open.kind === "image") {
        open.imageUrl = hostBridge.workspace.resolveAssetUrl(nextFilePath, basename(nextFilePath));
        void probeImageSignature(open);
      } else {
        const nextIsMarkdown = isMarkdownFile(nextFilePath);
        const nextIsSvg = isSvgFile(nextFilePath);
        if (open.managed.isMarkdown !== nextIsMarkdown || open.isSvg !== nextIsSvg) {
          open.isSvg = nextIsSvg;
          open.svgPreview = nextIsSvg;
          const nextMode: EditorMode = nextIsSvg ? "raw" : open.mode;
          open.mode = nextMode;
          const nextManaged = await buildTabState(
            open.id,
            nextFilePath,
            tabText(open, open.doc),
            nextMode,
            open.cursorOffset,
            open.lineEnding,
          );
          if (tabs.includes(open)) {
            open.managed = nextManaged;
            open.doc = nextManaged.state.doc;
            open.lineEnding = getStateLineEnding(nextManaged.state);
            open.rawLineEnding = detectDocumentLineEnding(nextManaged.state.doc, open.lineEnding);
            if (!open.dirty) open.savedDoc = nextManaged.state.doc;
            const head = nextManaged.state.selection.main.head;
            const lineInfo = nextManaged.state.doc.lineAt(head);
            open.cursorLine = lineInfo.number;
            open.cursorCol = head - lineInfo.from + 1;
            open.cursorOffset = head;
            if (samePath(activePath, nextFilePath)) {
              mountTabInView(open);
            }
          }
        }
      }
    }
    if (nextFileLineEndings) {
      void updateSettings({ fileLineEndings: nextFileLineEndings });
    }
    if (remappedAnyTab) {
      backlinksVersion += 1;
      scheduleHotExitSave();
    }
    await refreshWorkspaceTree();
    flashStatus(`Renamed to ${basename(res.value.path)}`);
  }

  async function confirmTrashNode(node: FileTreeNode) {
    confirmingTrashPath = null;
    if (sshEditLocked) {
      sshReconnectDialogOpen = true;
      return;
    }
    const res = await hostBridge.workspace.trashPath(node.path);
    if (!res.ok) {
      flashStatus(`Trash failed: ${res.error._tag}`);
      return;
    }
    const matching = tabs.filter((t) => isSameOrDescendantPath(t.filePath, node.path));
    for (const open of matching) {
      if (open.dirty) {
        markTabDeletedOnDisk(open);
      } else {
        await closeTab(open.filePath, { force: true });
      }
    }
    await refreshWorkspaceTree();
    flashStatus(`Moved ${node.name} to trash`);
  }

  function triggerSearch(nextQuery: string, nextCase = searchCaseSensitive) {
    searchQuery = nextQuery;
    searchCaseSensitive = nextCase;
    if (searchTimer) clearTimeout(searchTimer);
    if (!workspaceRoot || nextQuery.trim().length === 0) {
      searchResults = [];
      searchBusy = false;
      return;
    }
    searchBusy = true;
    searchTimer = setTimeout(async () => {
      if (!workspaceRoot) return;
      const res = await hostBridge.workspace.searchInFolder(workspaceRoot, nextQuery, {
        caseSensitive: nextCase,
      });
      searchBusy = false;
      if (res.ok) searchResults = res.value;
    }, 150);
  }

  const commandItems = $derived<PaletteItem[]>([
    {
      id: "cmd-save",
      label: "File: Save",
      shortcut: "Ctrl+S",
      run: () => {
        if (activePath) void saveTab(activePath);
      },
    },
    ...(activeTextTab
      ? [
          {
            id: "cmd-eol-lf",
            label: "File: Normalize Line Endings to Linux (LF)",
            run: () => normalizeActiveLineEnding("\n"),
          },
          {
            id: "cmd-eol-crlf",
            label: "File: Normalize Line Endings to Windows (CRLF)",
            run: () => normalizeActiveLineEnding("\r\n"),
          },
        ]
      : []),
    {
      id: "cmd-new",
      label: "File: New File in Workspace",
      shortcut: "Ctrl+Shift+N",
      run: () => startCreateFileIn(workspaceRoot),
    },
    {
      id: "cmd-mode-wysiwyg",
      label: "Markdown: Switch to WYSIWYG Live Preview",
      run: () => setActiveMode("wysiwyg"),
    },
    {
      id: "cmd-mode-raw",
      label: "Markdown: Switch to Raw Mode",
      run: () => setActiveMode("raw"),
    },
    {
      id: "cmd-mode-reading",
      label: "Markdown: Switch to Reading Mode",
      run: () => setActiveMode("reading"),
    },
    {
      id: "cmd-workspaces",
      label: "Workspace: Switch or Open Folder…",
      shortcut: "Ctrl+Shift+O",
      run: () => void openWorkspaceSelector(),
    },
    {
      id: "cmd-vim",
      label: settings.vimEnabled ? "Editor: Disable Vim Mode" : "Editor: Enable Vim Mode",
      run: () => void updateSettings({ vimEnabled: !settings.vimEnabled }),
    },
    {
      id: "cmd-wrap",
      label: settings.wordWrap ? "Editor: Disable Word Wrap" : "Editor: Enable Word Wrap",
      shortcut: "Alt+Z",
      run: () => void updateSettings({ wordWrap: !settings.wordWrap }),
    },
    {
      id: "cmd-autosave",
      label: settings.autosave ? "Editor: Disable Autosave" : "Editor: Enable Autosave",
      run: () => void updateSettings({ autosave: !settings.autosave }),
    },
    {
      id: "cmd-nav-back",
      label: "Navigate: Back",
      shortcut: "Alt+Left",
      run: () => void goBack(),
    },
    {
      id: "cmd-nav-forward",
      label: "Navigate: Forward",
      shortcut: "Alt+Right",
      run: () => void goForward(),
    },
    {
      id: "cmd-sidebar",
      label: "View: Toggle Sidebar",
      shortcut: "Ctrl+Shift+B",
      run: () => void updateSettings({ sidebarVisible: !settings.sidebarVisible }),
    },
    {
      id: "cmd-files",
      label: "View: Show Files",
      shortcut: "Ctrl+Shift+E",
      run: () => {
        if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
        sidebarTab = "files";
      },
    },
    {
      id: "cmd-backlinks",
      label: settings.backlinksEnabled ? "View: Disable Backlinks" : "View: Enable Backlinks",
      run: () => void updateSettings({ backlinksEnabled: !settings.backlinksEnabled }),
    },
    {
      id: "cmd-expand-all",
      label: "Files: Expand All Folders",
      run: () => expandAllDirs(),
    },
    {
      id: "cmd-collapse-all",
      label: "Files: Collapse All Folders",
      run: () => collapseAllDirs(),
    },
    {
      id: "cmd-search",
      label: "Search: Find in Folder",
      shortcut: "Ctrl+Shift+F",
      run: () => {
        if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
        sidebarTab = "search";
        queueMicrotask(() => searchPanelRef?.focusInput());
      },
    },
    ...(hostBridge.gitDiff
      ? [
          {
            id: "cmd-changes",
            label: "Git: Show Working Tree Changes",
            shortcut: "Ctrl+Shift+G",
            run: () => {
              if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
              sidebarTab = "changes";
              void refreshGitStats();
            },
          },
        ]
      : []),
    ...(hostBridge.reviewStore
      ? [
          {
            id: "cmd-add-file-comment",
            label: "Review: Add Comment on Current Selection",
            run: () => startFileReviewComment(),
          },
          {
            id: "cmd-copy-review-prompt",
            label: "Review: Copy AI Review Prompt",
            run: () => void copyReviewPrompt(),
          },
          {
            id: "cmd-export-review-file",
            label: "Review: Export Review File & Copy Path",
            run: () => void exportReviewFileAndCopyPath(),
          },
        ]
      : []),
    ...(hostBridge.connection
      ? [
          {
            id: "cmd-host-connection",
            label: isDesktopPlatform
              ? "Host: Remote Connections & SSH…"
              : "Host: Connection, SSH & Termux…",
            run: () => {
              connectionDialogOpen = true;
            },
          },
        ]
      : []),
    ...(isDesktopPlatform
      ? [
          {
            id: "cmd-toggle-remote-host",
            label: settings.remoteHostEnabled
              ? "Remote Host: Disable SSH Access"
              : "Remote Host: Enable SSH Access",
            run: () => {
              const nextEnabled = !settings.remoteHostEnabled;
              void updateSettings({ remoteHostEnabled: nextEnabled }).then(() => {
                const shimHint =
                  hostBridge.windowControls.platform === "win32"
                    ? "%USERPROFILE%\\.local\\bin\\inkshine-host.cmd"
                    : "~/.local/bin/inkshine-host";
                flashStatus(
                  nextEnabled
                    ? `SSH remote host enabled (shim: ${shimHint})`
                    : "SSH remote host disabled",
                );
              });
            },
          },
          {
            id: "cmd-add-remote-root",
            label: "Remote Host: Add Allowed Folder…",
            run: () => {
              void hostBridge.windowControls.openFolderDialog().then((picked) => {
                if (!picked) return;
                const existing = settings.remoteAllowedRoots ?? [];
                if (existing.includes(picked)) {
                  flashStatus(`Allowed folder already configured: ${picked}`);
                  return;
                }
                void updateSettings({
                  remoteAllowedRoots: [...existing, picked],
                }).then(() => flashStatus(`Allowed remote folder added: ${picked}`));
              });
            },
          },
        ]
      : []),
    {
      id: "cmd-options",
      label: "Preferences: Options / Settings…",
      shortcut: "Ctrl+Shift+,",
      run: () => {
        settingsDialogOpen = true;
      },
    },
    ...((hostBridge.windowControls.platform === "linux"
      ? (["omarchy", "system", "dark", "light"] as ThemePreference[])
      : (["system", "dark", "light"] as ThemePreference[])
    ).map((pref) => ({
      id: `cmd-theme-${pref}`,
      label: `Theme: Use ${pref[0]?.toUpperCase()}${pref.slice(1)}`,
      run: () => void updateSettings({ theme: pref }),
    }))),
    {
      id: "cmd-about",
      label: "Help: About Inkshine",
      detail: `Show installed version (v${appVersion}) and app information`,
      run: () => {
        aboutDialogOpen = true;
      },
    },
  ]);

  const filePaletteItems = $derived<PaletteItem[]>(
    allFiles.map((abs) => ({
      id: `file:${abs}`,
      label: basename(abs),
      detail: relativeLabel(abs),
      run: () => void openFile(abs),
    })),
  );

  function handleGlobalKeydown(event: KeyboardEvent) {
    if (activeCreateRequest) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void cancelCreateCliFile();
      }
      return;
    }
    const key = event.key.toLowerCase();
    if (event.key === "Escape" && tabOverflowMenuOpen) {
      tabOverflowMenuOpen = false;
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (key === "z") {
        event.preventDefault();
        event.stopPropagation();
        void updateSettings({ wordWrap: !settings.wordWrap });
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        void goBack();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        void goForward();
        return;
      }
    }
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.altKey) return;
    const target = event.target as HTMLElement | null;
    const inVimEditor = settings.vimEnabled && Boolean(target?.closest(".cm-editor"));

    if (key === "s" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (activePath) void saveTab(activePath);
    } else if (key === "b" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void updateSettings({ sidebarVisible: !settings.sidebarVisible });
    } else if (key === "e" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
      sidebarTab = "files";
    } else if (key === "p" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      paletteKind = "commands";
      paletteOpen = true;
    } else if (key === "f" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
      sidebarTab = "search";
      queueMicrotask(() => searchPanelRef?.focusInput());
    } else if (key === "g" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!settings.sidebarVisible) void updateSettings({ sidebarVisible: true });
      sidebarTab = "changes";
      void refreshGitStats();
    } else if (key === "m" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      cycleMode();
    } else if (key === "o" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void openWorkspaceSelector();
    } else if (key === "w" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (activePath) void closeTab(activePath);
    } else if (key === "n" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      startCreateFileIn(workspaceRoot);
    } else if (
      event.shiftKey &&
      (event.key === "," || event.key === "<" || event.code === "Comma")
    ) {
      event.preventDefault();
      event.stopPropagation();
      settingsDialogOpen = !settingsDialogOpen;
    } else if (!event.shiftKey && !inVimEditor) {
      // Unshifted shortcuts that overlap Vim (<C-w>, <C-n>, <C-p>) yield to Vim inside the editor.
      if (key === "w") {
        event.preventDefault();
        event.stopPropagation();
        if (activePath) void closeTab(activePath);
      } else if (key === "n") {
        event.preventDefault();
        event.stopPropagation();
        startCreateFileIn(workspaceRoot);
      } else if (key === "p") {
        event.preventDefault();
        event.stopPropagation();
        paletteKind = "files";
        paletteOpen = true;
      }
    }
  }

  onMount(() => {
    let unsubExternal: (() => void) | undefined;
    let unsubTheme: (() => void) | undefined;
    let unsubOpen: (() => void) | undefined;
    let unsubCreatePrompt: (() => void) | undefined;
    let unsubAbout: (() => void) | undefined;
    let unsubSettings: (() => void) | undefined;
    let unsubFlush: (() => void) | undefined;
    let unsubBack: (() => void) | undefined;
    let unsubConnection: (() => void) | undefined;

    const compactMq = window.matchMedia("(max-width: 768px)");
    const touchMq = window.matchMedia("(pointer: coarse)");
    const syncLayoutMedia = () => {
      isCompact = compactMq.matches;
      isTouch = touchMq.matches || hostBridge.windowControls.platform === "android";
    };
    syncLayoutMedia();
    compactMq.addEventListener("change", syncLayoutMedia);
    touchMq.addEventListener("change", syncLayoutMedia);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        maybeRunPendingAutoReconnect();
        return;
      }
      if (
        document.visibilityState === "hidden" &&
        (hostBridge.windowControls.platform === "android" ||
          hostBridge.windowControls.platform === "web")
      ) {
        void flushBeforeClose();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    unsubBack = hostBridge.windowControls.onBackRequest?.(() => {
      if (activeCreateRequest) {
        void cancelCreateCliFile();
        return true;
      }
      if (aboutDialogOpen) {
        aboutDialogOpen = false;
        return true;
      }
      if (settingsDialogOpen) {
        settingsDialogOpen = false;
        return true;
      }
      if (connectionDialogOpen) {
        connectionDialogOpen = false;
        return true;
      }
      if (sshReconnectDialogOpen) {
        sshReconnectDialogOpen = false;
        return true;
      }
      if (tabOverflowMenuOpen) {
        tabOverflowMenuOpen = false;
        return true;
      }
      if (paletteOpen) {
        paletteOpen = false;
        return true;
      }
      if (workspaceSelectorOpen) {
        workspaceSelectorOpen = false;
        return true;
      }
      if (fileCommentDraft) {
        fileCommentDraft = null;
        return true;
      }
      if (isCompact && settings.sidebarVisible) {
        void updateSettings({ sidebarVisible: false });
        return true;
      }
      if (activeDiff) {
        activeDiff = null;
        return true;
      }
      if (canGoBack) {
        void goBack();
        return true;
      }
      return false;
    });

    void (async () => {
      const loadedSettings = await hostBridge.settings.loadSettings();
      if (loadedSettings.ok) settings = loadedSettings.value;

      if (hostBridge.connection) {
        let initializedConn = false;
        const clearOpenWorkspaceUi = (preserveTabs = false) => {
          if (hotExitTimer) clearTimeout(hotExitTimer);
          if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
          if (openTabsSyncTimer) {
            clearTimeout(openTabsSyncTimer);
            openTabsSyncTimer = null;
          }
          treeRefreshSeq += 1;
          workspaceEpoch += 1;
          diffRefreshSeq += 1;
          diskCheckSeq.clear();
          if (!preserveTabs) {
            tabs = [];
            activePath = null;
            pendingClosePath = null;
            navHistory = EMPTY_NAV_HISTORY;
            mountTabInView(null);
          }
          tree = [];
          allFiles = [];
          expandedDirs = new Set();
          resolveCache = new Map();
          activeDiff = null;
          gitStats = [];
          isGitRepo = false;
          reviewComments = [];
          creatingInDir = null;
          renamingPath = null;
          confirmingTrashPath = null;
          searchResults = [];
        };

        const initialConn = await hostBridge.connection.getState();
        connectionState = initialConn;
        lastHandledReconnectTrigger = initialConn.sshReconnectTrigger ?? 0;
        windowKeyByHostRoot.set(`${connHostKey(initialConn)}|${workspaceRoot ?? ""}`, windowKey);
        let lastConnectedHostKey = initialConn.status === "connected" ? connHostKey(initialConn) : "";
        unsubConnection = hostBridge.connection.onStateChange((nextConn) => {
          const prevStatus = connectionState.status;
          connectionState = nextConn;
          if (!initializedConn) return;

          const nextHostKey = connHostKey(nextConn);
          const isIntentionalSshDisconnect =
            nextConn.mode === "ssh" &&
            nextConn.status === "disconnected" &&
            (nextConn.sshDisconnectReason === "intentional" ||
              (nextConn.sshDisconnectReason !== "connection-lost" &&
                !nextConn.sshReconnectAvailable));
          if (isIntentionalSshDisconnect && lastConnectedHostKey.startsWith("ssh|")) {
            sshReconnectDialogOpen = false;
            pendingAutoReconnectTrigger = null;
            clearSshReconnectUi();
            const hasDirty = tabs.some((t) => t.dirty);
            if (hasDirty) {
              void saveSessionNow();
              clearOpenWorkspaceUi(true);
              flashStatus(
                "SSH disconnected — unsaved tabs kept open locally. Copy or reconnect to save.",
              );
            } else {
              clearOpenWorkspaceUi(false);
            }
            workspaceRoot = null;
            lastConnectedHostKey = "";
            return;
          }

          if (
            nextConn.mode === "ssh" &&
            nextConn.status !== "connected" &&
            nextConn.sshDisconnectReason === "connection-lost"
          ) {
            if (tabs.length > 0) {
              void saveSessionNow();
            }
            const hasOpenContext = tabs.length > 0 || workspaceRoot !== null;
            if (hasOpenContext && !connectionDialogOpen && nextConn.status !== "connecting") {
              sshReconnectDialogOpen = true;
            }
            const nextTrigger = nextConn.sshReconnectTrigger ?? 0;
            if (nextTrigger > lastHandledReconnectTrigger) {
              if (sshReconnecting) {
                lastHandledReconnectTrigger = nextTrigger;
              } else {
                pendingAutoReconnectTrigger = nextTrigger;
                maybeRunPendingAutoReconnect();
              }
            }
            return;
          }

          const isSameHostReconnect =
            nextConn.status === "connected" &&
            prevStatus !== "connected" &&
            nextHostKey === lastConnectedHostKey;
          if (isSameHostReconnect) {
            sshReconnectDialogOpen = false;
            pendingAutoReconnectTrigger = null;
            clearSshReconnectUi();
            const epoch = workspaceEpoch;
            void (async () => {
              const nextRoot = await hostBridge.workspace.getWorkspaceRoot();
              if (epoch !== workspaceEpoch) return;
              if (nextRoot && !samePath(nextRoot, workspaceRoot)) {
                workspaceRoot = nextRoot;
              }
              await refreshWorkspaceTree();
              void refreshGitAndReviews();
              scheduleOpenTabsSync(0);
              if (
                settings.autosave &&
                tabs.some(
                  (t) =>
                    t.kind === "text" &&
                    t.dirty &&
                    t.conflictDiskContent === null &&
                    !t.deletedOnDisk,
                )
              ) {
                scheduleAutosave();
              }
            })();
            return;
          }

          const connectedHostChanged =
            nextConn.status === "connected" && nextHostKey !== lastConnectedHostKey;
          if (connectedHostChanged) {
            sshReconnectDialogOpen = false;
            pendingAutoReconnectTrigger = null;
            clearSshReconnectUi();
          }
          const prevSavePromise =
            connectedHostChanged && tabs.length > 0 ? saveSessionNow() : null;
          if (connectedHostChanged) {
            lastConnectedHostKey = nextHostKey;
            clearOpenWorkspaceUi(false);
          }

          if (connectedHostChanged || (nextConn.status === "connected" && prevStatus !== "connected")) {
            const epoch = workspaceEpoch;
            void (async () => {
              if (prevSavePromise) await prevSavePromise;
              const nextRoot = await hostBridge.workspace.getWorkspaceRoot();
              if (epoch !== workspaceEpoch) return;
              if (!samePath(nextRoot, workspaceRoot)) {
                workspaceRoot = nextRoot;
              }
              if (connectedHostChanged) {
                windowKey = resolveSessionWindowKey(nextConn, nextRoot);
              }
              await refreshWorkspaceTree();
              void refreshGitAndReviews();
              if (tabs.length === 0) {
                await restoreSession();
              }
            })();
            if (workspaceSelectorOpen) {
              void hostBridge.windowControls.listKnownWorkspaces().then((res) => {
                if (res.ok) knownWorkspaces = res.value;
              });
            }
          }
        });
        initializedConn = true;
      }

      const initialPalette = await hostBridge.theme.getActivePalette();
      palette = initialPalette;
      applyPaletteToDocument(initialPalette, settings.fontSizePx);

      unsubTheme = hostBridge.theme.onPaletteChange((nextPalette) => {
        palette = nextPalette;
        applyPaletteToDocument(nextPalette, settings.fontSizePx);
        if (editorView && activeTextTab) {
          reconfigureThemeMode(editorView, activeTextTab.managed, nextPalette.mode);
        }
      });

      unsubExternal = hostBridge.workspace.onExternalEvent((event) => {
        if (event.kind === "changed") {
          void handleExternalDiskChange(event.filePath, { forceImageReload: true });
          if (
            activeDiff &&
            matchesWorkspaceFile(workspaceRoot, activeDiff.filePath, event.filePath)
          ) {
            void refreshActiveDiff();
          }
          backlinksVersion += 1;
          // Belt-and-suspenders: if the OS only emitted "changed" for a newly created file, refresh the tree too.
          if (!allFiles.some((f) => samePath(f, event.filePath))) {
            scheduleTreeRefresh();
          }
        } else if (event.kind === "created") {
          scheduleTreeRefresh();
          if (tabs.some((t) => samePath(t.filePath, event.filePath))) {
            void handleExternalDiskChange(event.filePath, { forceImageReload: true });
          }
          if (
            activeDiff &&
            matchesWorkspaceFile(workspaceRoot, activeDiff.filePath, event.filePath)
          ) {
            void refreshActiveDiff();
          }
        } else if (event.kind === "deleted") {
          handleExternalDiskDelete(event.filePath);
          if (
            activeDiff &&
            matchesWorkspaceFile(workspaceRoot, activeDiff.filePath, event.filePath)
          ) {
            void refreshActiveDiff();
          }
          scheduleTreeRefresh();
        } else {
          scheduleTreeRefresh();
          scheduleOpenTabsSync(150);
        }
        scheduleGitRefresh();
      });

      unsubFlush = hostBridge.windowControls.onFlushRequest(flushBeforeClose);

      unsubOpen = hostBridge.windowControls.onOpenPathsRequest((paths) => {
        for (const p of paths) {
          void openFile(p);
        }
      });

      unsubCreatePrompt = hostBridge.windowControls.onCreateFilePrompt?.((requests) => {
        enqueueCreateFilePrompts(requests);
      });

      unsubAbout = hostBridge.windowControls.onOpenAboutRequest?.(() => {
        aboutDialogOpen = true;
      });

      unsubSettings = hostBridge.windowControls.onOpenSettingsRequest?.(() => {
        settingsDialogOpen = true;
      });

      // Open requested CLI files immediately so huge directories like $HOME never delay first paint.
      let lastOpenedInit: string | null = null;
      for (const initFile of hostBridge.initialContext.initialFiles) {
        const opened = await openFile(initFile, { skipHistory: true });
        if (opened) lastOpenedInit = opened;
      }

      // Load workspace tree, git stats, and prior session without blocking the initial file.
      if (workspaceRoot || pendingCreateQueue.length === 0) {
        void refreshWorkspaceTree();
        void refreshGitAndReviews();
        await restoreSession();
        if (lastOpenedInit && tabs.some((t) => samePath(t.filePath, lastOpenedInit))) {
          activateTab(lastOpenedInit, false, true);
        }
      }
      // Nothing to show (first run, or the last window had no folder): offer a workspace
      if (!workspaceRoot && tabs.length === 0 && pendingCreateQueue.length === 0) {
        void openWorkspaceSelector();
      }
    })();

    return () => {
      if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
      if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
      if (openTabsSyncTimer) clearTimeout(openTabsSyncTimer);
      compactMq.removeEventListener("change", syncLayoutMedia);
      touchMq.removeEventListener("change", syncLayoutMedia);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubExternal?.();
      unsubTheme?.();
      unsubOpen?.();
      unsubCreatePrompt?.();
      unsubAbout?.();
      unsubSettings?.();
      unsubFlush?.();
      unsubBack?.();
      unsubConnection?.();
      editorView?.destroy();
    };
  });
</script>

<svelte:window
  onkeydowncapture={handleGlobalKeydown}
  ondragover={(event) => event.preventDefault()}
  ondrop={(event) => event.preventDefault()}
  onmouseup={(event) => {
    if (event.button === 3) {
      event.preventDefault();
      void goBack();
    } else if (event.button === 4) {
      event.preventDefault();
      void goForward();
    }
  }}
  onfocus={() => {
    if (sshEditLocked) return;
    if (!workspaceRoot && pendingCreateQueue.length > 0) return;
    scheduleTreeRefresh(200);
    scheduleGitRefresh(250);
    scheduleOpenTabsSync(150);
  }}
/>

<div class="app-root" class:compact={isCompact} class:touch={isTouch}>
  <header class="topbar">
    <div class="topbar-left">
      <button
        type="button"
        class="icon-btn"
        aria-label="Toggle sidebar"
        title="Toggle sidebar (Ctrl+Shift+B)"
        onclick={() => void updateSettings({ sidebarVisible: !settings.sidebarVisible })}
      >
        ☰
      </button>
      {#if !isCompact}
        <div class="nav-group" role="group" aria-label="Navigation history">
          <button
            type="button"
            class="icon-btn nav-btn"
            aria-label="Navigate back"
            title="Navigate back (Alt+←)"
            disabled={!canGoBack}
            onclick={() => void goBack()}
          >
            ←
          </button>
          <button
            type="button"
            class="icon-btn nav-btn"
            aria-label="Navigate forward"
            title="Navigate forward (Alt+→)"
            disabled={!canGoForward}
            onclick={() => void goForward()}
          >
            →
          </button>
        </div>
      {/if}
      <div
        class="tabs-strip"
        role="tablist"
        bind:this={tabsStripEl}
        onwheel={handleTabsWheel}
      >
        {#each tabs as tab (tab.id)}
          <div
            class="tab-pill"
            class:active={tab.filePath === activePath}
            role="tab"
            aria-selected={tab.filePath === activePath}
            tabindex="0"
            onclick={() => activateTab(tab.filePath)}
            onkeydown={(e) => {
              if (e.key === "Enter") activateTab(tab.filePath);
            }}
          >
            <span class="tab-name" title={tab.filePath}>{tab.name}</span>
            {#if tab.deletedOnDisk}
              <span class="deleted-badge" title="Deleted on disk">!</span>
            {/if}
            {#if tab.dirty}
              <span class="dirty-dot" title="Unsaved changes">●</span>
            {:else if tab.externallyUpdatedAt}
              <span class="reloaded-badge" title="Updated from disk">↻</span>
            {/if}
            <button
              type="button"
              class="tab-close"
              aria-label={`Close ${tab.name}`}
              onclick={(e) => {
                e.stopPropagation();
                void closeTab(tab.filePath);
              }}
            >
              ×
            </button>
          </div>
        {/each}
      </div>
      {#if tabsOverflowing}
        <div class="tab-overflow-wrap">
          <button
            type="button"
            class="icon-btn tab-overflow-btn"
            class:active={tabOverflowMenuOpen}
            aria-label="Open tabs menu"
            aria-expanded={tabOverflowMenuOpen}
            title={`Show all ${tabs.length} open tabs`}
            onclick={(e) => {
              e.stopPropagation();
              tabOverflowMenuOpen = !tabOverflowMenuOpen;
            }}
          >
            ▾<span class="overflow-count">{tabs.length}</span>
          </button>
          {#if tabOverflowMenuOpen}
            <div
              class="tab-overflow-backdrop"
              role="presentation"
              onclick={() => (tabOverflowMenuOpen = false)}
            ></div>
            <div class="tab-overflow-menu" role="menu" aria-label="All open tabs">
              {#each tabs as tab (tab.id)}
                <div
                  class="tab-overflow-item"
                  class:active={tab.filePath === activePath}
                  role="menuitem"
                  tabindex="0"
                  onclick={() => {
                    tabOverflowMenuOpen = false;
                    activateTab(tab.filePath);
                  }}
                  onkeydown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      tabOverflowMenuOpen = false;
                      activateTab(tab.filePath);
                    }
                  }}
                >
                  <span class="overflow-item-name" title={tab.filePath}>{tab.name}</span>
                  {#if tab.deletedOnDisk}
                    <span class="deleted-badge" title="Deleted on disk">!</span>
                  {/if}
                  {#if tab.dirty}
                    <span class="dirty-dot" title="Unsaved changes">●</span>
                  {/if}
                  <button
                    type="button"
                    class="tab-close"
                    aria-label={`Close ${tab.name}`}
                    onclick={(e) => {
                      e.stopPropagation();
                      void closeTab(tab.filePath);
                    }}
                  >
                    ×
                  </button>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <div class="topbar-right">
      {#if isCompact}
        {#if activeTextTab?.managed.isMarkdown}
          <button
            type="button"
            class="pill-btn active mode-cycle-btn"
            title="Cycle Markdown view mode"
            onclick={cycleMode}
          >
            {activeTextTab.mode === "wysiwyg"
              ? "Live"
              : activeTextTab.mode === "raw"
                ? "Raw"
                : "Read"}
          </button>
        {:else if activeTextTab?.isSvg}
          <button
            type="button"
            class="pill-btn active mode-cycle-btn"
            title="Toggle SVG preview"
            onclick={() => setSvgPreview(!activeTextTab.svgPreview)}
          >
            {activeTextTab.svgPreview ? "Preview" : "Raw"}
          </button>
        {/if}

        <button
          type="button"
          class="icon-btn"
          aria-label="Command palette"
          title="Command Palette (Ctrl+Shift+P)"
          onclick={() => {
            paletteKind = "commands";
            paletteOpen = true;
          }}
        >
          ⌘
        </button>

        <button
          type="button"
          class="icon-btn"
          aria-label="Options"
          title="Options (Ctrl+Shift+,)"
          onclick={() => (settingsDialogOpen = true)}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      {:else}
        {#if activeTextTab?.managed.isMarkdown}
          <div class="mode-group" role="group" aria-label="Markdown view mode">
            {#each (["wysiwyg", "raw", "reading"] as const) as mode}
              <button
                type="button"
                class:active={activeTextTab.mode === mode}
                onclick={() => setActiveMode(mode)}
              >
                {mode === "wysiwyg" ? "Live" : mode === "raw" ? "Raw" : "Read"}
              </button>
            {/each}
          </div>
        {:else if activeTextTab?.isSvg}
          <div class="mode-group" role="group" aria-label="SVG view mode">
            <button
              type="button"
              class:active={activeTextTab.svgPreview}
              onclick={() => setSvgPreview(true)}
            >
              Preview
            </button>
            <button
              type="button"
              class:active={!activeTextTab.svgPreview}
              onclick={() => setSvgPreview(false)}
            >
              Raw
            </button>
          </div>
        {/if}

        <button
          type="button"
          class="pill-btn"
          class:active={settings.wordWrap}
          title="Toggle Word Wrap (Alt+Z)"
          onclick={() => void updateSettings({ wordWrap: !settings.wordWrap })}
        >
          WRAP
        </button>

        <button
          type="button"
          class="pill-btn"
          class:active={settings.vimEnabled}
          title="Toggle Vim mode"
          onclick={() => void updateSettings({ vimEnabled: !settings.vimEnabled })}
        >
          VIM
        </button>

        <button
          type="button"
          class="icon-btn"
          title="Command Palette (Ctrl+Shift+P)"
          onclick={() => {
            paletteKind = "commands";
            paletteOpen = true;
          }}
        >
          ⌘
        </button>

        <button
          type="button"
          class="icon-btn"
          aria-label="Options"
          title="Options (Ctrl+Shift+,)"
          onclick={() => (settingsDialogOpen = true)}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        {#if hostBridge.windowControls.showWindowControls}
          <div class="win-controls">
            <button type="button" title="Minimize" onclick={() => void hostBridge.windowControls.minimize()}>–</button>
            <button type="button" title="Maximize" onclick={() => void hostBridge.windowControls.toggleMaximize()}>□</button>
            <button type="button" class="close-btn" title="Close" onclick={() => void hostBridge.windowControls.close()}>×</button>
          </div>
        {/if}
      {/if}
    </div>
  </header>

  <div class="workspace-body">
    {#if settings.sidebarVisible}
      {#if isCompact}
        <div
          class="sidebar-backdrop"
          role="presentation"
          onclick={() => void updateSettings({ sidebarVisible: false })}
        ></div>
      {/if}
      <aside
        class="sidebar"
        class:drawer={isCompact}
        style:width={isCompact ? undefined : `${sidebarDragWidth ?? settings.sidebarWidthPx}px`}
      >
        <div class="sidebar-header">
          <div class="sidebar-tabs">
            <button
              type="button"
              class:active={sidebarTab === "files"}
              title="Files (Ctrl+Shift+E)"
              onclick={() => (sidebarTab = "files")}
            >
              Files
            </button>
            <button
              type="button"
              class:active={sidebarTab === "search"}
              onclick={() => {
                sidebarTab = "search";
                queueMicrotask(() => searchPanelRef?.focusInput());
              }}
            >
              Search
            </button>
            {#if hostBridge.gitDiff}
              <button
                type="button"
                class:active={sidebarTab === "changes"}
                title="Working-tree git changes (Ctrl+Shift+G)"
                onclick={() => {
                  sidebarTab = "changes";
                  void refreshGitStats();
                }}
              >
                Changes{#if gitStats.length > 0}<span class="tab-badge">{gitStats.length}</span>{/if}
              </button>
            {/if}
          </div>
        </div>

        {#if sidebarTab === "files"}
          <div class="sidebar-root-bar">
            <button
              type="button"
              class="sidebar-root-label"
              title={`${workspaceRoot ?? "No folder open"} · Switch workspace (Ctrl+Shift+O)`}
              onclick={() => void openWorkspaceSelector()}
            >
              {workspaceRoot ? basename(workspaceRoot) : "No folder open"} ▾
            </button>
            <div class="sidebar-actions">
              <button
                type="button"
                class="icon-btn small"
                title="Expand all folders"
                aria-label="Expand all folders"
                onclick={expandAllDirs}
              >
                ⊞
              </button>
              <button
                type="button"
                class="icon-btn small"
                title="Collapse all folders"
                aria-label="Collapse all folders"
                onclick={collapseAllDirs}
              >
                ⊟
              </button>
              <button
                type="button"
                class="icon-btn small"
                title="Refresh folder tree"
                aria-label="Refresh folder tree"
                onclick={() => void refreshWorkspaceTree()}
              >
                ↻
              </button>
              <button
                type="button"
                class="icon-btn small"
                title="New file in workspace root (Ctrl+Shift+N)"
                onclick={() => startCreateFileIn(workspaceRoot)}
              >
                +
              </button>
            </div>
          </div>
          {#if isCreatingAtRoot && workspaceRoot}
            <div class="root-create-wrap">
              <input
                bind:this={rootCreateInputEl}
                bind:value={rootCreateDraft}
                class="root-create-input"
                type="text"
                aria-label="New file name"
                placeholder="new-file.md or dir/file.md"
                onkeydown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (workspaceRoot) void submitCreateFile(workspaceRoot, rootCreateDraft);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    creatingInDir = null;
                  }
                }}
                onblur={() => {
                  if (rootCreateDraft.trim() && workspaceRoot) {
                    void submitCreateFile(workspaceRoot, rootCreateDraft);
                  } else {
                    creatingInDir = null;
                  }
                }}
              />
            </div>
          {/if}
          <div class="tree-scroll" role="tree">
            {#if tree.length === 0}
              <div class="sidebar-empty">
                {workspaceRoot ? "Empty folder" : "Open a folder with Ctrl+Shift+O."}
              </div>
            {:else}
              {#each tree as node (node.path)}
                <FileTreeNodeView
                  {node}
                  depth={0}
                  {activePath}
                  {expandedDirs}
                  {creatingInDir}
                  {renamingPath}
                  {confirmingTrashPath}
                  onToggleDir={toggleDir}
                  onExpandDir={expandDir}
                  onOpenFile={(p) => {
                    closeDrawerIfCompact();
                    void openFile(p);
                  }}
                  onStartCreateInDir={(dir) => startCreateFileIn(dir)}
                  onSubmitCreate={(dir, name) => void submitCreateFile(dir, name)}
                  onCancelCreate={() => (creatingInDir = null)}
                  onStartRename={(n) => {
                    if (sshEditLocked) {
                      sshReconnectDialogOpen = true;
                      return;
                    }
                    creatingInDir = null;
                    confirmingTrashPath = null;
                    renamingPath = n.path;
                  }}
                  onSubmitRename={(n, nextName) => void submitRenameNode(n, nextName)}
                  onCancelRename={() => (renamingPath = null)}
                  onRequestTrash={(n) => {
                    if (sshEditLocked) {
                      sshReconnectDialogOpen = true;
                      return;
                    }
                    creatingInDir = null;
                    renamingPath = null;
                    confirmingTrashPath = n.path;
                  }}
                  onConfirmTrash={(n) => void confirmTrashNode(n)}
                  onCancelTrash={() => (confirmingTrashPath = null)}
                />
              {/each}
            {/if}
          </div>
        {:else if sidebarTab === "search"}
          <SearchPanel
            bind:this={searchPanelRef}
            query={searchQuery}
            caseSensitive={searchCaseSensitive}
            searching={searchBusy}
            results={searchResults}
            onQueryChange={(q) => triggerSearch(q)}
            onToggleCase={() => triggerSearch(searchQuery, !searchCaseSensitive)}
            onSelectMatch={(m) => {
              closeDrawerIfCompact();
              void openFile(m.filePath, { jumpLine: m.line, jumpCol: m.column });
            }}
          />
        {:else}
          <ChangesPanel
            {isGitRepo}
            loading={gitLoading}
            stats={gitStats}
            selectedFile={activeDiff?.filePath ?? null}
            onSelectDiff={(rel) => void openDiffFor(rel)}
            onOpenFile={(rel) => {
              closeDrawerIfCompact();
              if (workspaceRoot) void openFile(joinPath(workspaceRoot, rel));
            }}
            onRefresh={() => void refreshGitStats()}
          />
        {/if}
        {#if hostBridge.reviewStore && workspaceRoot && (sidebarTab === "changes" || reviewComments.length > 0)}
          <ReviewPanel
            comments={reviewComments}
            collapsed={reviewCollapsed}
            onToggleCollapse={() => (reviewCollapsed = !reviewCollapsed)}
            onCopyPrompt={() => void copyReviewPrompt()}
            onExportFile={hostBridge.reviewStore.exportReviewFile
              ? () => void exportReviewFileAndCopyPath()
              : undefined}
            onOpenComment={(comment) => {
              closeDrawerIfCompact();
              if (comment.context === "diff" && isGitRepo) {
                void openDiffFor(comment.filePath);
              } else if (workspaceRoot) {
                void openFile(joinPath(workspaceRoot, comment.filePath), {
                  jumpLine: comment.startLine,
                });
              }
            }}
            onToggleStatus={(comment) => void toggleReviewStatus(comment)}
            onDelete={(id) => void deleteReviewComment(id)}
          />
        {/if}
        {#if showBacklinks && sidebarTab !== "changes"}
          <BacklinksPanel
            {backlinks}
            collapsed={backlinksCollapsed}
            relativeName={relativeLabel}
            onToggle={() => (backlinksCollapsed = !backlinksCollapsed)}
            onOpen={(link) => {
              closeDrawerIfCompact();
              void openFile(link.filePath, { jumpLine: link.line });
            }}
          />
        {/if}
      </aside>
      {#if !isCompact}
        <div
          class="sidebar-resizer"
          class:dragging={sidebarDragWidth !== null}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={SIDEBAR_MIN_PX}
          aria-valuemax={SIDEBAR_MAX_PX}
          aria-valuenow={sidebarDragWidth ?? settings.sidebarWidthPx}
          onpointerdown={startSidebarResize}
          ondblclick={() => void updateSettings({ sidebarWidthPx: DEFAULT_SETTINGS.sidebarWidthPx })}
        ></div>
      {/if}
    {/if}

    <main class="editor-area">
      {#if sshEditLocked}
        <div class="ssh-lock-banner" role="alert">
          <span class="ssh-lock-msg">
            SSH disconnected ({connectionState.sshTarget ?? "SSH"}) — file is read-only until reconnected
          </span>
          <div class="deleted-actions">
            <button
              type="button"
              class="btn-primary"
              onclick={() => {
                sshReconnectDialogOpen = true;
              }}
            >
              Reconnect
            </button>
            <button
              type="button"
              class="btn-secondary"
              onclick={() => {
                sshReconnectDialogOpen = false;
                connectionDialogOpen = true;
              }}
            >
              Host &amp; Storage…
            </button>
          </div>
        </div>
      {/if}

      {#if pendingCloseTab}
        <div class="close-confirm-banner" role="alert">
          <span class="close-confirm-msg">
            Save changes to <strong>{pendingCloseTab.name}</strong> before closing?
          </span>
          <div class="deleted-actions">
            {#if pendingCloseTab.kind === "text"}
              <button
                type="button"
                class="btn-primary"
                onclick={() => void saveAndClosePendingTab()}
              >
                Save &amp; Close
              </button>
            {/if}
            <button
              type="button"
              class="btn-secondary"
              onclick={() => void closeTab(pendingCloseTab.filePath, { force: true })}
            >
              Discard Changes
            </button>
            <button
              type="button"
              class="btn-secondary"
              onclick={() => (pendingClosePath = null)}
            >
              Cancel
            </button>
          </div>
        </div>
      {/if}

      {#if activeDiff}
        <DiffViewer
          filePath={activeDiff.filePath}
          original={activeDiff.original}
          modified={activeDiff.modified}
          comments={reviewComments}
          compact={isCompact}
          onAddComment={addReviewComment}
          onToggleStatus={(comment) => void toggleReviewStatus(comment)}
          onDeleteComment={(id) => void deleteReviewComment(id)}
          onOpenFile={() => {
            if (workspaceRoot && activeDiff) {
              const target = joinPath(workspaceRoot, activeDiff.filePath);
              activeDiff = null;
              void openFile(target);
            }
          }}
          onRefresh={() => {
            if (activeDiff) void refreshActiveDiff();
          }}
          onClose={() => (activeDiff = null)}
        />
      {/if}

      {#if !activeDiff && activeTab?.deletedOnDisk}
        <div class="deleted-banner" role="alert">
          <span class="deleted-msg">
            <strong>{activeTab.name}</strong> was deleted on disk.
          </span>
          <div class="deleted-actions">
            {#if activeTextTab}
              <button
                type="button"
                class="btn-primary"
                onclick={() => void saveTab(activeTextTab.filePath, true)}
              >
                Save to Recreate
              </button>
            {/if}
            <button
              type="button"
              class="btn-secondary"
              onclick={() => void closeTab(activeTab.filePath)}
            >
              Close Tab
            </button>
          </div>
        </div>
      {/if}

      {#if !activeDiff && activeTextTab?.conflictDiskContent !== null && activeTextTab}
        <ConflictBanner
          fileName={activeTextTab.name}
          localContent={tabText(activeTextTab, activeTextTab.doc)}
          diskContent={activeTextTab.conflictDiskContent}
          onReloadDisk={() => void reloadConflictedTab(activeTextTab)}
          onKeepMine={() => void keepMineOnConflict(activeTextTab)}
          onOpenFullDiff={() => {
            if (activeTextTab && activeTextTab.conflictDiskContent !== null) {
              activeDiff = {
                filePath: relativeLabel(activeTextTab.filePath),
                original: activeTextTab.conflictDiskContent,
                modified: tabText(activeTextTab, activeTextTab.doc),
                source: "conflict",
                tabFilePath: activeTextTab.filePath,
              };
            }
          }}
        />
      {/if}

      {#if !activeDiff && activeTab?.kind === "image"}
        <ImageViewer
          filePath={activeTab.filePath}
          name={activeTab.name}
          srcUrl={activeTab.imageUrl}
        />
      {:else if !activeDiff && activeTextTab?.isSvg && activeTextTab.svgPreview}
        <ImageViewer
          filePath={activeTextTab.filePath}
          name={activeTextTab.name}
          srcUrl={svgDataUrl(tabText(activeTextTab, activeTextTab.doc))}
        />
      {/if}

      {#if fileCommentDraft}
        <div class="file-comment-bar" role="dialog" aria-label="Add review comment">
          <div class="file-comment-head">
            <span>
              Comment on <strong>{fileCommentDraft.filePath}</strong>
              ({fileCommentDraft.startLine === fileCommentDraft.endLine
                ? `line ${fileCommentDraft.startLine}`
                : `lines ${fileCommentDraft.startLine}–${fileCommentDraft.endLine}`})
            </span>
            <button type="button" onclick={() => (fileCommentDraft = null)}>×</button>
          </div>
          <textarea
            bind:this={fileCommentInputEl}
            bind:value={fileCommentDraft.body}
            rows="2"
            placeholder="Write a review comment for the AI agent… (Ctrl+Enter to save)"
            onkeydown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                fileCommentDraft = null;
              } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void submitFileReviewComment();
              }
            }}
          ></textarea>
          <div class="file-comment-foot">
            <button type="button" onclick={() => (fileCommentDraft = null)}>Cancel</button>
            <button
              type="button"
              class="primary"
              disabled={!fileCommentDraft.body.trim()}
              onclick={() => void submitFileReviewComment()}
            >
              Add Comment
            </button>
          </div>
        </div>
      {/if}

      <div
        class="editor-stage"
        class:hidden={activeDiff !== null ||
          activeTab?.kind === "image" ||
          Boolean(activeTextTab?.isSvg && activeTextTab.svgPreview)}
        bind:this={editorHostEl}
      >
        {#if !activeTab}
          <div class="empty-state">
            <img class="empty-logo" src="./logo.svg" alt="Inkshine logo" width="76" height="76" />
            <h1>Inkshine</h1>
            <p>Fast Markdown &amp; code editor for AI-assisted projects.</p>
            {#if isTouch}
              <div class="empty-actions">
                <button
                  type="button"
                  class="empty-action-btn primary"
                  onclick={() => void openWorkspaceSelector()}
                >
                  Open Folder…
                </button>
                {#if hostBridge.connection}
                  <button
                    type="button"
                    class="empty-action-btn"
                    onclick={() => (connectionDialogOpen = true)}
                  >
                    SSH / Termux / Remote Host…
                  </button>
                {/if}
                {#if allFiles.length > 0}
                  <button
                    type="button"
                    class="empty-action-btn"
                    onclick={() => {
                      paletteKind = "files";
                      paletteOpen = true;
                    }}
                  >
                    Quick Open File
                  </button>
                {/if}
              </div>
            {:else}
              <div class="empty-hints">
                <span><kbd>Ctrl+P</kbd> Quick open file</span>
                <span><kbd>Ctrl+Shift+P</kbd> Command palette</span>
                <span><kbd>Ctrl+Shift+F</kbd> Search in folder</span>
                <span><kbd>Ctrl+Shift+M</kbd> Cycle Markdown mode</span>
                <span><kbd>Ctrl+Shift+O</kbd> Switch workspace</span>
              </div>
            {/if}
          </div>
        {/if}
      </div>

      {#if isTouch && activeTextTab && !activeDiff && !(activeTextTab.isSvg && activeTextTab.svgPreview)}
        <MobileEditorToolbar
          view={editorView}
          isMarkdown={activeTextTab.managed.isMarkdown}
          mode={activeTextTab.mode}
          vimEnabled={settings.vimEnabled}
          dirty={activeTextTab.dirty}
          locked={sshEditLocked}
          onLockedAction={() => {
            sshReconnectDialogOpen = true;
          }}
          onSave={() => {
            if (activePath) void saveTab(activePath);
          }}
          onCycleMode={cycleMode}
          onSetMode={setActiveMode}
        />
      {/if}
    </main>
  </div>

  <footer class="statusbar">
    <div class="status-left">
      {#if activeTab}
        {#if !isCompact}
          <span class="status-path">{relativeLabel(activeTab.filePath)}</span>
          <span class="status-sep">·</span>
        {/if}
        {#if activeTab.kind === "image"}
          <span>Image</span>
        {:else}
          {#if !isCompact}
            <span>{activeTab.managed.languageName}</span>
            <span class="status-sep">·</span>
          {/if}
          <span>Ln {activeTab.cursorLine}, Col {activeTab.cursorCol}</span>
        {/if}
      {:else}
        <span>Ready</span>
      {/if}
      <span class="status-notice" role="status" aria-live="polite" aria-atomic="true">
        {statusNotice ?? ""}
      </span>
    </div>
    <div class="status-right">
      {#if isCompact && activeTextTab?.dirty}
        <button
          type="button"
          class="status-pill"
          onclick={() => activePath && void saveTab(activePath)}
        >
          Save
        </button>
      {/if}
      {#if activeTextTab && workspaceRoot && hostBridge.reviewStore}
        <button
          type="button"
          class="status-btn"
          title="Add AI review comment on current line or selection"
          onclick={startFileReviewComment}
        >
          + Comment
        </button>
        {#if !isCompact || Boolean(hostBridge.connection) || showLineEndingStatus}
          <span class="status-sep">·</span>
        {/if}
      {/if}
      {#if hostBridge.connection}
        <button
          type="button"
          class="status-btn status-host"
          title="Configure SSH, Termux, or Remote Host connection"
          onclick={() => (connectionDialogOpen = true)}
        >
          {connectionState.mode === "local"
            ? settings.remoteHostEnabled
              ? "Host: On"
              : "Local"
            : connectionState.mode === "local-saf"
              ? "SAF"
              : connectionState.mode === "termux"
                ? "Termux"
                : connectionState.mode === "ssh"
                  ? sshEditLocked
                    ? "SSH (Locked)"
                    : "SSH"
                  : "Remote"}
        </button>
      {/if}
      {#if hostBridge.connection && (!isCompact || showLineEndingStatus)}
        <span class="status-sep">·</span>
      {:else if !isCompact &&
        settings.remoteHostEnabled &&
        (hostBridge.windowControls.platform === "linux" ||
          hostBridge.windowControls.platform === "darwin" ||
          hostBridge.windowControls.platform === "win32")}
        <button
          type="button"
          class="status-btn status-host"
          title="SSH Remote Host access is enabled (click to disable)"
          onclick={() =>
            void updateSettings({ remoteHostEnabled: false }).then(() =>
              flashStatus("SSH remote host disabled"),
            )}
        >
          SSH: On
        </button>
        <span class="status-sep">·</span>
      {/if}
      {#if showLineEndingStatus && activeLineEndingStatus}
        <button
          type="button"
          class="status-btn"
          class:status-line-ending-warn={activeLineEndingStatus.isWarning}
          data-testid="status-line-ending"
          data-warning={activeLineEndingStatus.isWarning ? "true" : "false"}
          title={activeLineEndingStatus.tooltip}
          aria-label={activeLineEndingStatus.ariaLabel}
          onclick={() => normalizeActiveLineEnding(activeLineEndingStatus.targetOnClick)}
        >
          {#if activeLineEndingStatus.isWarning}⚠ {/if}{activeLineEndingStatus.label}
        </button>
        {#if !isCompact}
          <span class="status-sep">·</span>
        {/if}
      {/if}
      {#if !isCompact}
        <button
          type="button"
          class="status-btn"
          onclick={() => void updateSettings({ autosave: !settings.autosave })}
        >
          Autosave: {settings.autosave ? "On" : "Off"}
        </button>
        <span class="status-sep">·</span>
        <button
          type="button"
          class="status-btn"
          title="Options & Theme (Ctrl+Shift+,)"
          onclick={() => (settingsDialogOpen = true)}
        >
          {palette?.name ?? "Theme"}
        </button>
      {/if}
      {#if !isCompact ||
        showLineEndingStatus ||
        Boolean(hostBridge.connection) ||
        Boolean(activeTextTab?.dirty) ||
        Boolean(activeTextTab && workspaceRoot && hostBridge.reviewStore)}
        <span class="status-sep">·</span>
      {/if}
      <button
        type="button"
        class="status-btn status-version"
        title={`About Inkshine (v${appVersion})`}
        aria-label="About Inkshine"
        onclick={() => (aboutDialogOpen = true)}
      >
        v{appVersion}
      </button>
    </div>
  </footer>

  <CommandPalette
    open={paletteOpen}
    placeholder={paletteKind === "files" ? "Open file by name…" : "Run command…"}
    items={paletteKind === "files" ? filePaletteItems : commandItems}
    onClose={() => (paletteOpen = false)}
  />

  <WorkspaceSelector
    open={workspaceSelectorOpen}
    workspaces={knownWorkspaces}
    currentRoot={workspaceRoot}
    supportsMultipleWindows={hostBridge.windowControls.supportsMultipleWindows ?? true}
    {connectionState}
    platform={hostBridge.windowControls.platform}
    remoteHostEnabled={settings.remoteHostEnabled}
    onOpenConnection={hostBridge.connection ? () => (connectionDialogOpen = true) : undefined}
    onOpen={(folder, newWindow) => void openWorkspace(folder, newWindow)}
    onForget={(folder) => void forgetWorkspace(folder)}
    onClose={() => (workspaceSelectorOpen = false)}
  />

  {#if hostBridge.connection}
    <ConnectionDialog
      open={connectionDialogOpen}
      connection={hostBridge.connection}
      workspace={hostBridge.workspace}
      state={connectionState}
      currentRoot={workspaceRoot}
      platform={hostBridge.windowControls.platform}
      {settings}
      onUpdateSettings={updateSettings}
      onPickAllowedFolder={() => hostBridge.windowControls.openFolderDialog()}
      onOpenWorkspace={(folder) => void openWorkspace(folder, false)}
      onPickSafFolder={() => void openWorkspace(null, false)}
      onClose={() => (connectionDialogOpen = false)}
    />

    <SshReconnectDialog
      open={sshReconnectDialogOpen && sshEditLocked && !connectionDialogOpen}
      {connectionState}
      busy={sshReconnecting}
      errorMessage={sshReconnectError}
      passphraseRequired={sshReconnectPassphraseRequired}
      hostKeyChallenge={sshReconnectHostKeyChallenge}
      remoteHostDisabled={sshReconnectRemoteDisabled}
      onReconnect={attemptSshReconnect}
      onOpenHostSettings={() => {
        sshReconnectDialogOpen = false;
        connectionDialogOpen = true;
      }}
      onDisconnect={() => void disconnectFromReconnectDialog()}
      onViewReadOnly={() => {
        sshReconnectDialogOpen = false;
      }}
    />
  {/if}

  <SettingsDialog
    open={settingsDialogOpen}
    {settings}
    platform={hostBridge.windowControls.platform}
    {appVersion}
    activePaletteName={palette?.name}
    {connectionState}
    hasHostConnection={Boolean(hostBridge.connection)}
    onUpdateSettings={updateSettings}
    onOpenHostStorage={hostBridge.connection ? () => (connectionDialogOpen = true) : undefined}
    onOpenAbout={() => (aboutDialogOpen = true)}
    onClose={() => (settingsDialogOpen = false)}
  />

  <AboutDialog
    open={aboutDialogOpen}
    {appVersion}
    platform={hostBridge.windowControls.platform}
    {runtimeInfo}
    onOpenExternalUrl={(url) => void openDocumentLink(url, activePath ?? "")}
    onClose={() => (aboutDialogOpen = false)}
  />

  <CreateFileDialog
    request={activeCreateRequest}
    busy={createFileBusy}
    errorMessage={createFileError}
    onConfirm={() => void confirmCreateCliFile()}
    onCancel={() => void cancelCreateCliFile()}
  />
</div>

<style>
  .app-root {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
    width: 100vw;
    background: var(--ink-bg);
    color: var(--ink-fg);
  }
  .app-root.touch .topbar,
  .app-root.compact .topbar {
    height: calc(44px + var(--ink-safe-top, 0px));
    padding: var(--ink-safe-top, 0px) calc(8px + var(--ink-safe-right, 0px)) 0
      calc(6px + var(--ink-safe-left, 0px));
  }
  .app-root.touch .icon-btn {
    width: 36px;
    height: 36px;
    font-size: 16px;
  }
  .app-root.touch .tab-pill {
    height: 32px;
    font-size: 13px;
  }
  .app-root.touch .tab-close {
    width: 24px;
    height: 24px;
    font-size: 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .mode-cycle-btn {
    min-height: 30px;
    padding: 3px 10px;
    font-size: 12px;
  }
  .sidebar-backdrop {
    position: fixed;
    top: calc(44px + var(--ink-safe-top, 0px));
    right: 0;
    bottom: 0;
    left: 0;
    background: rgba(0, 0, 0, 0.45);
    z-index: 55;
  }
  .sidebar.drawer {
    position: fixed;
    top: calc(44px + var(--ink-safe-top, 0px));
    bottom: 0;
    left: 0;
    width: min(85vw, 320px);
    z-index: 60;
    border-right: 1px solid var(--ink-border);
    box-shadow: 12px 0 32px rgba(0, 0, 0, 0.45);
    padding-bottom: var(--ink-safe-bottom, 0px);
    padding-left: var(--ink-safe-left, 0px);
  }
  .empty-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    max-width: 340px;
  }
  .empty-action-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface);
    color: var(--ink-fg);
    border-radius: 8px;
    padding: 10px 16px;
    font-size: 13.5px;
    font-weight: 500;
    cursor: pointer;
  }
  .empty-action-btn.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 20%, var(--ink-surface));
    font-weight: 600;
  }
  .status-pill {
    border: 1px solid var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 20%, transparent);
    color: var(--ink-accent);
    border-radius: 4px;
    padding: 1px 7px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .status-host {
    color: var(--ink-accent);
    font-weight: 600;
  }
  .app-root.compact .statusbar {
    height: auto;
    min-height: calc(24px + var(--ink-safe-bottom, 0px));
    padding: 3px calc(10px + var(--ink-safe-right, 0px))
      calc(3px + var(--ink-safe-bottom, 0px)) calc(10px + var(--ink-safe-left, 0px));
  }
  .app-root.compact .status-version {
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .app-root.compact .sidebar-tabs button {
    min-height: 32px;
    padding: 4px 10px;
    font-size: 13px;
  }
  .app-root.compact .icon-btn.small {
    width: 32px;
    height: 32px;
    font-size: 15px;
  }
  .app-root.compact .root-create-input {
    height: 34px;
    font-size: 13.5px;
  }
  .topbar {
    height: calc(36px + var(--ink-safe-top, 0px));
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--ink-surface);
    border-bottom: 1px solid var(--ink-border);
    padding: var(--ink-safe-top, 0px) calc(8px + var(--ink-safe-right, 0px)) 0
      calc(6px + var(--ink-safe-left, 0px));
    gap: 8px;
    -webkit-app-region: drag;
    user-select: none;
  }
  .topbar button,
  .tabs-strip,
  .tab-pill,
  .tab-overflow-wrap {
    -webkit-app-region: no-drag;
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }
  .topbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .tabs-strip {
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    overflow-y: hidden;
    min-width: 0;
    scrollbar-width: none;
  }
  .tabs-strip::-webkit-scrollbar {
    display: none;
  }
  .tab-overflow-wrap {
    position: relative;
    flex-shrink: 0;
  }
  .tab-overflow-btn {
    width: auto;
    padding: 0 6px;
    gap: 3px;
    font-size: 11.5px;
    border: 1px solid var(--ink-border);
  }
  .tab-overflow-btn.active {
    border-color: var(--ink-accent);
    color: var(--ink-accent);
  }
  .overflow-count {
    font-size: 10.5px;
    color: var(--ink-accent);
  }
  .tab-overflow-backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
  }
  .tab-overflow-menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    min-width: 210px;
    max-width: 320px;
    max-height: 320px;
    overflow-y: auto;
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    border-radius: 7px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
    padding: 4px;
    z-index: 50;
  }
  .tab-overflow-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border-radius: 5px;
    font-size: 12.5px;
    color: var(--ink-muted-fg);
    cursor: pointer;
  }
  .tab-overflow-item:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .tab-overflow-item.active {
    background: color-mix(in srgb, var(--ink-accent) 18%, transparent);
    color: var(--ink-fg);
  }
  .overflow-item-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tab-pill {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 8px 0 10px;
    border-radius: 5px;
    font-size: 12.5px;
    color: var(--ink-muted-fg);
    cursor: pointer;
    flex-shrink: 0;
  }
  .tab-pill:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .tab-pill.active {
    background: var(--ink-bg);
    color: var(--ink-fg);
    border: 1px solid var(--ink-border);
  }
  .dirty-dot {
    color: var(--ink-accent);
    font-size: 10px;
  }
  .deleted-badge {
    color: var(--ink-red);
    font-size: 11px;
    font-weight: 700;
  }
  .reloaded-badge {
    color: var(--ink-green);
    font-size: 12px;
  }
  .deleted-banner,
  .close-confirm-banner,
  .ssh-lock-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .deleted-banner {
    background: color-mix(in srgb, var(--ink-red) 15%, var(--ink-surface));
    border-bottom: 1px solid var(--ink-red);
  }
  .close-confirm-banner,
  .ssh-lock-banner {
    background: color-mix(in srgb, var(--ink-yellow, var(--ink-accent)) 15%, var(--ink-surface));
    border-bottom: 1px solid var(--ink-yellow, var(--ink-accent));
  }
  .deleted-actions {
    display: flex;
    gap: 6px;
  }
  .deleted-actions button {
    padding: 4px 10px;
    border-radius: 5px;
    font-size: 12px;
    cursor: pointer;
  }
  .deleted-actions .btn-secondary {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .deleted-actions .btn-primary {
    border: 1px solid var(--ink-accent);
    background: var(--ink-accent);
    color: var(--ink-bg);
    font-weight: 600;
  }
  .tab-close {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    cursor: pointer;
    padding: 0 2px;
    border-radius: 3px;
    line-height: 1;
  }
  .tab-close:hover {
    background: var(--ink-border);
    color: var(--ink-fg);
  }
  .icon-btn {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    width: 26px;
    height: 26px;
    border-radius: 5px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .icon-btn:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .icon-btn:disabled {
    opacity: 0.34;
    cursor: default;
  }
  .icon-btn:disabled:hover {
    background: transparent;
    color: var(--ink-muted-fg);
  }
  .nav-group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
  }
  .nav-btn {
    width: 24px;
    font-size: 13px;
  }
  .mode-group {
    display: inline-flex;
    background: var(--ink-bg);
    border: 1px solid var(--ink-border);
    border-radius: 6px;
    padding: 2px;
  }
  .mode-group button {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 4px;
    cursor: pointer;
  }
  .mode-group button.active {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    font-weight: 600;
  }
  .pill-btn {
    border: 1px solid var(--ink-border);
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 5px;
    cursor: pointer;
  }
  .pill-btn.active {
    border-color: var(--ink-accent);
    color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 15%, transparent);
  }
  .win-controls {
    display: flex;
    gap: 2px;
    margin-left: 4px;
  }
  .win-controls button {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    width: 26px;
    height: 26px;
    border-radius: 4px;
    cursor: pointer;
  }
  .win-controls button:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .win-controls .close-btn:hover {
    background: var(--ink-red);
    color: var(--ink-bg);
  }
  .workspace-body {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .sidebar {
    display: flex;
    flex-direction: column;
    background: var(--ink-surface);
    flex-shrink: 0;
    min-height: 0;
    overflow: hidden;
  }
  .sidebar-resizer {
    width: 5px;
    margin-left: -2px;
    margin-right: -2px;
    cursor: col-resize;
    flex-shrink: 0;
    position: relative;
    z-index: 5;
  }
  .sidebar-resizer::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 2px;
    width: 1px;
    background: var(--ink-border);
    transition: background 0.12s ease, width 0.12s ease, left 0.12s ease;
  }
  .sidebar-resizer:hover::after,
  .sidebar-resizer.dragging::after {
    background: var(--ink-accent);
    width: 3px;
    left: 1px;
  }
  .sidebar-actions {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .icon-btn.small {
    width: 22px;
    height: 22px;
    font-size: 13px;
  }
  .sidebar-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 8px;
    border-bottom: 1px solid var(--ink-border);
  }
  .sidebar-tabs {
    display: flex;
    gap: 4px;
  }
  .sidebar-tabs button {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 12px;
    padding: 3px 8px;
    border-radius: 4px;
    cursor: pointer;
  }
  .sidebar-tabs button.active {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    font-weight: 600;
  }
  .tab-badge {
    margin-left: 4px;
    padding: 0 5px;
    border-radius: 9px;
    font-size: 10px;
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
    color: var(--ink-accent);
  }
  .sidebar-root-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 4px 6px 2px 10px;
    min-width: 0;
  }
  .sidebar-root-label {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    text-align: left;
    cursor: pointer;
    padding: 2px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--ink-muted-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .root-create-wrap {
    padding: 2px 8px 6px;
  }
  .root-create-input {
    width: 100%;
    height: 24px;
    padding: 0 7px;
    border: 1px solid var(--ink-accent);
    border-radius: 4px;
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-size: 12.5px;
    outline: none;
  }
  .tree-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 4px 0 12px;
  }
  .sidebar-empty {
    padding: 16px 12px;
    font-size: 12.5px;
    color: var(--ink-muted-fg);
  }
  .editor-area {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .editor-stage {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    position: relative;
  }
  .editor-stage.hidden {
    display: none;
  }
  .empty-state {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--ink-muted-fg);
    gap: 8px;
    padding: 24px;
  }
  .empty-logo {
    width: 76px;
    height: 76px;
    margin-bottom: 4px;
    user-select: none;
    -webkit-user-drag: none;
  }
  .empty-state h1 {
    margin: 0;
    font-size: 24px;
    color: var(--ink-fg);
    letter-spacing: -0.02em;
  }
  .empty-state p {
    margin: 0 0 12px;
    font-size: 14px;
  }
  .empty-hints {
    display: grid;
    grid-template-columns: repeat(2, minmax(180px, auto));
    gap: 8px 20px;
    font-size: 12.5px;
  }
  .empty-hints kbd {
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    color: var(--ink-fg);
    margin-right: 6px;
    font-size: 11px;
  }
  .statusbar {
    height: calc(24px + var(--ink-safe-bottom, 0px));
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 calc(12px + var(--ink-safe-right, 0px)) var(--ink-safe-bottom, 0px)
      calc(12px + var(--ink-safe-left, 0px));
    background: var(--ink-surface);
    border-top: 1px solid var(--ink-border);
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    user-select: none;
  }
  .status-left,
  .status-right {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .status-path {
    color: var(--ink-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .status-notice {
    color: var(--ink-accent);
    margin-left: 8px;
  }
  .status-notice:empty {
    display: none;
  }
  .status-btn {
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    padding: 0;
  }
  .status-btn:hover {
    color: var(--ink-fg);
  }
  .status-btn.status-line-ending-warn {
    color: var(--ink-yellow, var(--ink-accent));
    background: color-mix(in srgb, var(--ink-yellow, var(--ink-accent)) 14%, transparent);
    border: 1px solid color-mix(in srgb, var(--ink-yellow, var(--ink-accent)) 45%, transparent);
    border-radius: 4px;
    padding: 0 6px;
    line-height: 1.45;
    font-weight: 600;
    white-space: nowrap;
  }
  .status-btn.status-line-ending-warn:hover {
    color: var(--ink-yellow, var(--ink-accent));
    background: color-mix(in srgb, var(--ink-yellow, var(--ink-accent)) 24%, transparent);
    border-color: var(--ink-yellow, var(--ink-accent));
  }
  .file-comment-bar {
    padding: 8px 12px;
    background: var(--ink-surface);
    border-bottom: 1px solid var(--ink-accent);
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12.5px;
  }
  .file-comment-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--ink-muted-fg);
  }
  .file-comment-head strong {
    color: var(--ink-fg);
  }
  .file-comment-head button {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    cursor: pointer;
    font-size: 15px;
  }
  .file-comment-bar textarea {
    width: 100%;
    padding: 6px 8px;
    border-radius: 5px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font: inherit;
    resize: vertical;
    outline: none;
  }
  .file-comment-bar textarea:focus {
    border-color: var(--ink-accent);
  }
  .file-comment-foot {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .file-comment-foot button {
    border: 1px solid var(--ink-border);
    background: transparent;
    color: var(--ink-fg);
    border-radius: 5px;
    padding: 3px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  .file-comment-foot button.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 20%, transparent);
    font-weight: 600;
  }
  .file-comment-foot button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
</style>
