# AGENTS.md — Development Guide for AI Agents & Contributors

This repository contains **Inkshine**, a standalone, fast Markdown and code editor built for AI-assisted software projects.

## Core Invariants (Never Violate)

1. **Zero-Byte Mutation:** Opening a file, scrolling, or switching between Live Preview (`wysiwyg`), Raw (`raw`), and Reading (`reading`) modes must **never** alter a single byte of the document. CRLF line endings must be preserved on save when every line break in the file is CRLF.
2. **Browser-Pure Core Packages:** `packages/contracts/src`, `packages/editor-core/src`, and `packages/ui/src` must have **zero** imports from Node.js (`node:*`), Electron (`electron`), `@inkshine/workspace-fs`, `@inkshine/shell`, or `@inkshine/host-server`. This is enforced by `tests/boundaries.test.ts` so the editor can host over HTTP + SSE (`@inkshine/host-server`) and on Android.
3. **Zero Repo Pollution:** Never write `.obsidian/`, index databases, or config files into a user's project directory. All settings, hot-exit sessions, known workspaces, trash, and AI review comments live under central XDG directories (`~/.config/inkshine/`, `~/.local/share/inkshine/`, `~/.cache/inkshine/`).
4. **No Live User Config in Tests:** Tests must always isolate XDG directories via `INKSHINE_CONFIG_DIR`, `INKSHINE_DATA_DIR`, `INKSHINE_CACHE_DIR`, and `INKSHINE_SOCKET_PATH`. Never touch the developer's live `~/.config/inkshine` or `~/.local/share/inkshine`.
5. **No `window.prompt()` / `window.confirm()`:** Electron does not support native browser prompt/confirm dialogs. Always use inline Svelte inputs or custom modal components.

## Monorepo Layout

```text
packages/
  contracts/      # Result<T,E>, branded types, Valibot schemas, wikilink parser, adapter interfaces (browser-pure)
  editor-core/    # CM6 engine, 3 modes, live preview, tables, KaTeX math, Mermaid, wikilinks, Vim, themes (browser-pure)
  ui/             # Svelte 5 + Vite UI: tabs, sidebar, search, diff viewer, review panel, image viewer, ConnectionDialog (browser-pure)
  workspace-fs/   # Local Node WorkspaceAdapter: path confinement, atomic save, bounded BFS tree, async watcher, ripgrep search, LinkIndex, Omarchy theme
  git-diff/       # Local GitDiffAdapter: git working-tree stats and HEAD vs working-tree diff pairs
  review-store/   # Central ReviewStoreAdapter: versioned JSON storage + AI Markdown prompt formatter
  host-server/    # Authenticated HTTP + SSE host server (`inkshine-host.cjs`) for Termux & remote access
  shell/          # Electron main/preload, custom inkshine-asset:// protocol, Unix-socket/pipe IPC, SSH2 client, `is` / `inkshine` CLI
android/          # Native Kotlin Android WebView shell (SAF + Termux + embedded SSH client)
packaging/        # Isolated electron-builder configs and Arch Linux PKGBUILD
```

## Commands

```bash
pnpm check             # Biome lint + TypeScript typecheck + Vitest + UI, shell & host-server builds
pnpm lint              # biome check .
pnpm format            # biome format --write .
pnpm typecheck         # tsc --noEmit + svelte-check across all packages
pnpm test              # vitest run (unit + architectural boundary tests)
pnpm build             # Vite UI + esbuild shell + host-server builds
pnpm stage:desktop     # Stage desktop app bundle into dist/desktop-app/
pnpm android:build     # Build debug Android APK via rootless Podman
pnpm test:e2e          # Real Electron E2E test suite (runs offscreen in Podman on Linux; use pnpm test:e2e:host for host display)
pnpm test:e2e:android  # Android E2E test suite (runs headless Android 15 emulator in Podman + KVM when available; use pnpm test:e2e:android:waydroid for Waydroid)
pnpm bench             # Editor speed & byte-safety benchmark (tests/bench-editor.mjs)
```

See [docs/development.md](docs/development.md) for full build, Podman packaging, and Android signing details.

> **Note:** If running Electron E2E from an Electron-hosted terminal (e.g. VS Code or T3 Code), `ELECTRON_RUN_AS_NODE=1` may be set in the environment. Both `packages/shell/bin/inkshine.mjs` and `tests/e2e-electron.mjs` strip `ELECTRON_RUN_AS_NODE` automatically.

## Keyboard Shortcut Rules

App-level shortcuts are handled in capture phase (`onkeydowncapture` in `packages/ui/src/App.svelte`) to prevent CodeMirror or Vim from swallowing them.

- **Use `Ctrl+Shift+<key>` or `Alt+<key>`** for global app shortcuts so they never conflict with Vim (`<C-b>`, `<C-f>`, `<C-n>`, `<C-p>`, `<C-w>`, `<C-o>`, `<C-e>`), CodeMirror (`Ctrl+F`, `Ctrl+G`, `Ctrl+D`, `Ctrl+Z`, `Ctrl+Y`), or Chromium/Electron.
- Current conflict-free bindings: `Ctrl+S` (Save), `Ctrl+Shift+B` (Toggle Sidebar), `Ctrl+Shift+E` (Files), `Ctrl+Shift+F` (Search), `Ctrl+Shift+G` (Git Changes), `Ctrl+Shift+O` (Workspaces), `Ctrl+Shift+P` (Command Palette), `Ctrl+Shift+M` (Cycle Markdown Mode), `Ctrl+Shift+N` (New File), `Ctrl+Shift+W` (Close Tab), `Alt+Z` (Toggle Word Wrap).
- Unshifted `Ctrl+P`, `Ctrl+N`, `Ctrl+W` automatically yield to Vim when Vim mode is enabled and focus is inside `.cm-editor`.
- Electron's default menu is cleared on Linux/Windows (`Menu.setApplicationMenu(null)`) so `Ctrl+W` closes the active tab instead of closing the entire window; on macOS, a minimal menu omits `role: "close"` so `Cmd+W` likewise closes only the active tab.

## Coding Conventions

- **TypeScript:** Strict mode (`strict: true`, `noUncheckedIndexedAccess`). Validate untrusted inputs at disk/IPC boundaries with Valibot (`packages/contracts/src/schemas.ts`). Prefer `v.optional(..., default)` when adding new fields to `EditorSettingsSchema` so existing `settings.json` files upgrade seamlessly.
- **Formatting & Linting:** Biome (`biome.json`) is the single source of truth; run `pnpm lint` before committing.
- **Error Handling:** Return `Result<T, AppError>` (`ok(...)` / `err(...)`) across adapter boundaries rather than throwing raw exceptions.
- **File Security:** All filesystem reads/writes and `inkshine-asset://` requests must confine paths (`confinePath`) to prevent `..` traversal and symlink escapes.
- **Large Directory Safety:** `listWorkspaceTree` uses a breadth-first walk with an entry cap (`DEFAULT_MAX_TREE_ENTRIES = 5000`), skips unreadable subdirectories per-directory, and `WorkspaceWatcher` attaches subdirectory watches asynchronously so opening a single file in `$HOME` never blocks first paint.

## Git & Parallel Agent Workflow

- **Atomic Commits:** Keep each feature, bug fix, or enhancement in its own focused, atomic commit. Never mix unrelated changes in the same staged change set or commit.
- **Isolated Sub-Agents:** When a request spans multiple independent features, fixes, or enhancements, prefer delegating each change to a sub-agent in a separate thread with its own isolated git worktree/branch (`isolation: "worktree"` or `git worktree`), verifying and merging or committing each cleanly one at a time.

## Documentation Map

- [README.md](README.md) — Overview, features, and install downloads
- [docs/architecture.md](docs/architecture.md) — Package architecture, data flow, and remote/mobile hosts
- [docs/features.md](docs/features.md) — User-facing features and full shortcut reference
- [docs/diff-review-and-ai.md](docs/diff-review-and-ai.md) — Working with Git diffs, inline review comments, and AI coding agents
- [docs/remote-hosts.md](docs/remote-hosts.md) — Built-in SSH host opt-in, allowed folders, Tailscale Serve, and SSH tunnels
- [docs/android.md](docs/android.md) — Android app storage modes, Termux setup, and mobile editing
- [docs/development.md](docs/development.md) — Local setup, tests, desktop packaging, Android builds, and release signing
