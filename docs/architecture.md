# Architecture Overview

**Inkshine** is structured as a strict pnpm monorepo separating **browser-pure editor/UI packages** from **host/OS adapters**. This allows the desktop Electron app, the authenticated remote host server, and the native Android client to share the exact same editor without forking.

## Package Dependency Graph

```text
                ┌──────────────────────────┐
                │   @inkshine/contracts    │  Result<T,E>, Valibot schemas,
                │      (browser-pure)      │  adapter interfaces, wikilinks
                └────────────┬─────────────┘
                             │
          ┌──────────────────┼──────────────────┐
          ▼                  ▼                  ▼
┌──────────────────┐ ┌──────────────┐ ┌──────────────────┐
│  @inkshine/      │ │ @inkshine/   │ │ @inkshine/       │
│  editor-core     │ │ workspace-fs │ │ git-diff         │
│  (browser-pure)  │ │ (Node)       │ │ (Node)           │
└────────┬─────────┘ └──────┬───────┘ └────────┬─────────┘
         │                  │                  │
         ▼                  ▼                  │
┌──────────────────┐ ┌──────────────┐          │
│  @inkshine/ui    │ │ @inkshine/   │          │
│  Svelte 5 + Vite │ │ review-store │          │
│  (browser-pure)  │ │ (Node)       │          │
└────────┬─────────┘ └──────┬───────┘          │
         │                  │                  │
         └──────────────────┴──────────────────┘
                            │
                            ▼
                  ┌──────────────────┐
                  │  @inkshine/shell │  Electron desktop host
                  │  (Desktop Host)  │  (local + SSH2/HTTP routing)
                  └──────────────────┘
                  ┌──────────────────────┐
                  │ @inkshine/host-server│  Authenticated HTTP + SSE host
                  │ (Termux / Remote)    │  for Android & remote access
                  └──────────────────────┘
                  ┌──────────────────────┐
                  │ android/             │  Native Kotlin WebView shell
                  │ (SAF + Termux + SSH) │  (dev.inkshine.app)
                  └──────────────────────┘
```

The browser-purity invariant is tested automatically by `tests/boundaries.test.ts`.

## Host Bridge (`InkshineHostBridge`)

`packages/ui` communicates exclusively through `window.__inkshineHost` (implemented by Electron IPC on desktop, `HttpHostClient` for remote desktop/HTTPS/Termux hosts, `android-bridge.ts` for native SAF/Termux/SSH on Android, or the in-memory `createBrowserDemoBridge()` when running `pnpm dev` in a standalone browser):

| Adapter | Desktop Implementation | Responsibility |
|---|---|---|
| `workspace` | `packages/workspace-fs` via Electron IPC | Bounded BFS tree listing, confined file read/write/create/rename/trash, atomic writes, async pruned watcher, ripgrep/Node search, opt-in backlinks, `inkshine-asset://` URLs |
| `settings` | `CentralSettingsStore` (`env-paths`) | XDG `settings.json`, `hot-exit.json`, `known-workspaces.json` |
| `theme` | `omarchy-theme.ts` | Watches Omarchy `colors.toml` live; falls back to built-in dark/light palettes |
| `windowControls` | Electron `BrowserWindow` + `dialog` | Frameless window actions, workspace switching, close-flush handshake, CLI handoff |
| `gitDiff` | `LocalGitDiffAdapter` (`packages/git-diff`) | `git status --porcelain=v1 -z`, staged/unstaged numstat, `HEAD:<path>` vs working-tree diff pairs |
| `reviewStore` | `CentralReviewStore` (`packages/review-store`) | Central `reviews/<project-hash>/review.json` persistence and AI Markdown prompt export |

## Editor Engine (`packages/editor-core`)

Built on **CodeMirror 6** and `@lezer/markdown`:

- **Viewport-Scoped Inline Live Preview (`live-preview.ts`):** Builds decorations only for `view.visibleRanges` (headings, emphasis, strikethrough, inline code, `==highlight==`, task checkboxes, links, wikilinks, inline KaTeX math, fenced code block copy chips, and per-row CSS Grid tables). Revealing only the active line/row preserves 100% lossless editing and natural vertical keyboard/Vim movement.
- **Block Widgets (`block-widgets.ts`):** `StateField` managing folded YAML frontmatter chips, Mermaid SVG diagrams, standalone local image previews, and `$$ ... $$` display KaTeX math blocks. Docs `<= 256 KB` scan the whole document for rock-solid scroll height stability; larger docs grow a monotonic window and defer rescans while typing.
- **Dynamic Compartments (`controller.ts`):** Mode (`wysiwyg`/`raw`/`reading`), Vim (`@replit/codemirror-vim`), theme (`dark`/`light`), and word wrap (`EditorView.lineWrapping`) reconfigure live without recreating `EditorState` or losing undo history.
- **Byte-Exact Line Endings:** Detects all-CRLF files and pins `EditorState.lineSeparator` + clipboard input filtering so saves never flip CRLF to LF.
- **Selection Contrast (`theme.ts`):** `.cm-selectionLayer` sits above `.cm-content` backgrounds with `pointer-events: none` and translucent accent tinting so selection stays visible over code blocks, inline code, and active lines.

## Desktop Shell & CLI (`packages/shell`)

- **Fast Single-Instance Handoff:** `packages/shell/bin/inkshine.mjs` connects to a per-user Unix domain socket (`$XDG_RUNTIME_DIR/inkshine-<uid>.sock` on Unix, `\\.\pipe\inkshine-<user>` on Windows) and hands off CLI paths to an already-running Electron instance in ~15–25 ms. Packaged desktop binaries also register Electron's single-instance lock (`second-instance`), macOS `open-file`, and a minimal macOS menu preserving `Cmd+W` for closing tabs.
- **Per-Window Cross-Platform Remote Routing:** `packages/shell` embeds a pure-JS `ssh2` client (`DesktopSshController` + `DesktopSshStore`) and `HttpHostClient` alongside local filesystem adapters, allowing any desktop window on Windows, macOS, or Linux to connect independently to another host over SSH (including OS SSH agent + TOFU `known_hosts` + `ProxyJump`) or HTTPS while keeping local settings and hot-exit local.
- **Confined Asset Protocol:** `inkshine-asset://local/?win=<id>&doc=<path>&asset=<rel>` routes remote window asset loads through the window's active `HttpHostClient` or resolves local asset paths with `confinePath` (canonicalizing symlinks via `realpath`) so neither Markdown image embeds nor the Image Viewer can escape outside the document's directory.
- **Close-Flush Handshake:** On window close, main pauses closing and sends `window:flush`; the renderer writes dirty files (if autosave is enabled) and saves `hot-exit.json`, then replies `window:flushed`.

## Remote Hosts & Mobile

Because `contracts`, `editor-core`, and `ui` contain zero Node/Electron code:
- **Remote Host Server (`packages/host-server`):** Bundles `@inkshine/workspace-fs`, `@inkshine/git-diff`, and `@inkshine/review-store` into an authenticated HTTP + SSE server (`inkshine-host.cjs`) shipped inside desktop packages, opt-in gated (`remoteHostEnabled`), and confined to host-configured allowed folders (`remoteAllowedRoots`, overridable only locally with `remoteAllowAnyFolder` or `--allow-any-folder`) across directory browsing, workspace opening, RPCs, asset serving, and remote `settings.save`. See [Remote Hosts & Built-in SSH](remote-hosts.md).
- **Android Client (`android/`):** Native Kotlin WebView app (`dev.inkshine.app`) supporting standalone Storage Access Framework (SAF) folders, an embedded pure-JVM SSH client (`mwiede/jsch` + Keystore-wrapped keys + TOFU `known_hosts`), Termux loopback host, and HTTPS Remote hosts (see [Inkshine on Android](android.md)).
