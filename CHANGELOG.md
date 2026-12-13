# Changelog

All notable changes to Inkshine will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
