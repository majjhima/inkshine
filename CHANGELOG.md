# Changelog

All notable changes to Inkshine will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - Unreleased

### Added
- **Options dialog & live theme picker:** Manage user settings from a single dialog (`Ctrl+Shift+,`, gear icon, or status bar palette name) with a visual theme picker (`Omarchy`, live `System`, `Dark`, `Light`), font size, sidebar width, default Markdown mode, word wrap, Vim mode, backlinks, autosave delay presets, and quick links to **Host & Storage…** and **About Inkshine…**.
- **About dialog & git dev version tracking:** View the running version and distribution info in the About dialog (accessible from the status bar, Command Palette, and Options dialog) and via `inkshine --version` / `is --version`, including commit-ahead dev versions between release tags.
- **Line-ending normalization, per-file memory & statusbar warnings:** Normalize files between Linux (`LF`) and Windows (`CRLF`) with per-file preference memory across edits, and show a status bar warning badge (`⚠ Mixed`, `⚠ CRLF`, `⚠ LF` — visible on compact screens too) whenever a file has mixed or non-standard endings for the current OS.
- **Android RAM-only SSH Key Agent & biometric unlock:** Keep unlocked SSH keys strictly in memory with configurable TTL auto-lock (`5 min`, `15 min`, `1 hour`, `Until app closes`), optional screen-off lock, Lock / Lock All controls, Android Keystore biometric/device-lock timed unlock, and on-device Ed25519 key generation.
- **Restricted OpenSSH `authorized_keys` generation:** Automatically build a single-line restricted entry (`restrict,port-forwarding,permitopen="127.0.0.1:*",command="..."`) locking keys to `inkshine-host` with loopback forwarding only (no `--workspace`, no `$SSH_ORIGINAL_COMMAND`), with copy/view controls in **Host & Storage** and automatic post-connect `workspaces.open` for saved profile folders.
- **Inline SSH key removal confirmation:** Require origin-aware inline confirmation (listing affected saved SSH profiles) before removing a key, warning clearly when deleting an Inkshine-generated key permanently destroys the private key while imported keys leave the original external file untouched.
- **SSH disconnect edit-lock, auto-reconnect & remembered folder:** Lock open SSH files into a byte-safe read-only state on unexpected disconnect while preserving tabs, cursor, scroll position, and dirty edits; automatically prompt biometric/passphrase unlock and reconnect on resume; and remember the last SSH workspace folder per profile/host to restore on reconnect.
- **Workspaces dialog active host display:** Show the active Host & Storage system, connection status indicator, and incoming SSH host badge directly inside the Workspaces dialog.
- **Missing CLI file confirmation:** Prompt before creating a file specified on the command line that does not exist yet, identifying the target or new workspace and exiting cleanly without creating a workspace on cancel.

### Changed
- **Automatic CLI & shortcut installation:** Packaged desktop builds (especially Linux AppImage, plus macOS and Windows) automatically install `is` and `inkshine` CLI commands and desktop application shortcuts on launch.
- **Trailing newline on save:** Ensure non-empty files end with a trailing newline using the file's active line ending on save, while preserving zero-byte mutation on open, scroll, and mode switches.
- **Closest known workspace reuse on CLI open:** Resolve CLI file arguments against open and known workspace roots (deepest match) with zero filesystem scanning so opening nested files never creates redundant parent workspaces.
- **Versioned Android APK outputs & signing diagnostics:** Copy local `pnpm android:build` / `pnpm android:build:release` APKs to `release/Inkshine-<version>-android-universal[-unsigned|-debug].apk` matching GitHub Release artifact names (keeping Gradle's raw outputs intact), add secret-free signing status diagnostics with fail-closed `--signed` / partial-env checks, and pass `-PrequireSigning=true` on tagged CI release builds.

### Fixed
- **Windows desktop-integration tests:** Handle Windows backslash `TryExec` escaping and file permission modes properly in `desktop-integration.test.ts`.

## [0.1.0] - Initial Public Release

### Added
- **Three-mode Markdown & code editor:** Live Preview (`wysiwyg`), Raw (`raw`), and read-only Reading (`reading`) modes built on CodeMirror 6 with zero-byte mutation guarantees and CRLF line-ending preservation.
- **Rich Markdown rendering:** Per-row lossless CSS Grid tables, folded YAML frontmatter chips, syntax-labeled fenced code blocks with one-click copy, inline and display KaTeX math (`$...$` and `$$...$$`), Mermaid diagrams, local images (including paths with spaces), `==highlights==`, task checkboxes, and `[[wikilinks]]`.
- **Navigation, files & media:** Collapsible workspace tree, inline create/rename/central-trash delete, folder-wide search (`ripgrep` with pure Node fallback), back/forward history (`Alt+Left` / `Alt+Right`), clickable external & local links, Image Viewer with zoom/fit controls, SVG live Preview/Raw toggle, and live reload for in-place and atomic external edits plus window-focus sync.
- **Git changes & AI review workflow:** Working-tree diff sidebar (`Ctrl+Shift+G`), Unified & Split DiffViewer, inline line/range/file review comments stored centrally without repo pollution, stale-comment tracking, and one-click AI prompt / markdown export.
- **Built-in SSH & remote host access (`@inkshine/host-server`):** Authenticated HTTP + SSE host server (also published as standalone `inkshine-host.cjs` for headless hosts), embedded desktop (`ssh2`) and Android (`mwiede/jsch`) SSH clients with TOFU `known_hosts`, key/config import (`ProxyJump`), opt-in `--require-opt-in` gating, `remoteAllowedRoots` folder confinement, Tailscale Serve HTTPS, and manual SSH loopback tunnels.
- **Standalone Android app (`android/`, `dev.inkshine.app`):** Native Kotlin WebView shell with Storage Access Framework (SAF) local editing, on-device Termux loopback host (`git` + `rg` + live file watching), Android Keystore AES-GCM encryption for SSH keys and remote Bearer tokens, overlay drawer, and soft-keyboard accessory toolbar.
- **Desktop shell & CLI (`is` / `inkshine`):** Fast single-instance handoff over Unix domain socket / Windows named pipe, hot-exit session restore, inline unsaved-tab close confirmation, autosave, optional Vim mode, word wrap toggle (`Alt+Z`), Omarchy live theme sync on Linux, and packaging for Linux (AppImage, `.deb`, Arch `PKGBUILD`), macOS (`.dmg`, `.zip`), Windows (NSIS, portable), and Android (APK).
- **Security hardening:** Production Content Security Policy, sandboxed Electron renderer and Android WebView isolation, path confinement (including root mutation guards and `@revoked` `known_hosts` enforcement), safe Git subprocess flags, and confined `inkshine-asset://` media serving.
