![](docs/logo.svg)

# Inkshine

Fast, lightweight standalone Markdown and code editor built for projects created with AI.

## Highlights

- **Open anything from CLI (`is` / `inkshine`):** `is .`, `is plan.md`, `inkshine src/app.ts` — single-instance socket/pipe handoff, zero vault setup, zero repo pollution.
- **Three-mode Markdown editing:** WYSIWYG Live Preview, Raw Markdown, and Read-Only Reading Mode — backed by a viewport-scoped [CodeMirror 6](https://codemirror.net/) engine that **never alters a single byte** on open or mode switch.
- **Lossless tables & rich blocks:** Tables render visually when unfocused and reveal raw Markdown cleanly when you edit them. Includes folded YAML frontmatter, local images (with spaces), [Mermaid](https://mermaid.js.org/) diagrams, and [KaTeX](https://katex.org/) inline/block math.
- **Built-in Image & SVG Viewer:** Open local images in a read-only viewer with Fit-to-Window and zoom controls, and toggle `.svg` files between live Preview and Raw XML editing.
- **Clickable Links:** `Ctrl+Click` / `Cmd+Click` (or plain click in Reading mode) opens external URLs in your system browser and relative local file links directly in Inkshine.
- **Common coding languages + optional Vim & Word Wrap:** Syntax highlighting, folding, bracket matching, toggleable [`@replit/codemirror-vim`](https://github.com/replit/codemirror-vim), and horizontal-scroll word-wrap toggle (`Alt+Z`).
- **Git Diff & AI Review Workflow:** Working-tree Changes tab (`Ctrl+Shift+G`), Unified & Split diff viewer, inline line/range comments stored centrally (zero repo pollution), and one-click AI review prompt copy.
- **AI-workflow resilient:** Live-reload when an AI agent or external tool modifies a clean open file on disk (preserving cursor and scroll), plus a non-blocking conflict bar for dirty buffers.
- **Cross-platform, mobile & remote ready:** Ships for Linux, macOS, Windows, and Android (with Termux `git` and `rg` integration) plus built-in SSH and remote host support across Desktop and Android ([Remote Hosts & SSH](docs/remote-hosts.md)), keeping `packages/contracts`, `packages/editor-core`, and `packages/ui` strictly browser-pure.
- **Omarchy / Hyprland friendly:** Native Wayland Ozone, minimal frameless chrome, and automatic live syncing with [Omarchy](https://omarchy.org/) system themes.

## Download & Install

Prebuilt binaries for `v0.1.0` are published on [GitHub Releases](https://github.com/majjhima/inkshine/releases).

### Linux
- **AppImage:** Download `Inkshine-<version>-linux-x86_64.AppImage`, make it executable (`chmod +x`), and launch it. On launch, it automatically installs `~/.local/bin/inkshine`, `~/.local/bin/is`, icons, and a `.desktop` application shortcut (subsequent `is` / `inkshine` launches return to the shell immediately).
- **Debian / Ubuntu (`.deb`):** Download `Inkshine-<version>-linux-amd64.deb` and install with `sudo apt install ./Inkshine-*.deb` (installs `/usr/bin/inkshine`, `/usr/bin/is`, and the desktop entry).
- **Arch Linux / Omarchy:** Build with [`packaging/arch/PKGBUILD`](packaging/arch/PKGBUILD) (uses your system `electron` package and provides `inkshine`, `is`, and `inkshine-host`), or install directly from a git checkout:

```bash
scripts/install-local.sh              # builds, links ~/.local/bin/is and inkshine, adds a .desktop entry
scripts/install-local.sh --uninstall
```

### macOS *(unsigned v0.1.0)*
- Download `Inkshine-<version>-macos-arm64.dmg` (Apple Silicon) or `Inkshine-<version>-macos-x64.dmg` (Intel) and drag **Inkshine** to `/Applications`. Launching the app automatically installs the `inkshine` and `is` CLI wrappers in `~/.local/bin`.
- Because `v0.1.0` builds are unsigned, macOS Gatekeeper may show an "unidentified developer" prompt on first launch: right-click **Inkshine.app** → **Open** (or run `xattr -cr /Applications/Inkshine.app`).

### Windows *(unsigned v0.1.0)*
- Download `Inkshine-<version>-windows-x64-nsis.exe` (installer — creates desktop/Start Menu shortcuts and adds `inkshine` and `is` to `PATH`) or `Inkshine-<version>-windows-x64-portable.exe`.
- Because `v0.1.0` builds are unsigned, Windows SmartScreen may prompt on first run: click **More info** → **Run anyway**.

### Android
- Download `Inkshine-<version>-android-universal.apk` from [GitHub Releases](https://github.com/majjhima/inkshine/releases) (or track via Obtainium).
- Works out of the box on local Android folders via SAF, and connects to Termux (`nodejs`, `git`, `ripgrep`) or remote hosts over SSH/Tailscale for full git diffs, ripgrep search, and live file watching. See the [Android & Termux Guide](docs/android.md) and [Remote Hosts & SSH](docs/remote-hosts.md).

### Headless / Remote Host
- Download standalone `inkshine-host.cjs` from [GitHub Releases](https://github.com/majjhima/inkshine/releases) (single self-contained bundle requiring Node.js 20+ with zero `node_modules` dependencies; optional `git` and `rg`).
- See [Remote Hosts & SSH](docs/remote-hosts.md) for headless Linux setup, including running `sshd` + `inkshine-host` inside a rootless Podman Quadlet behind `tailscale serve`.

## Architecture

```text
packages/
  contracts/      # Transport-agnostic Result, branded types, Valibot schemas, adapter interfaces
  editor-core/    # Viewport-scoped CM6 live preview, 3 modes, code languages, Vim wiring, themes
  ui/             # Svelte 5 + Vite editor interface (browser-pure; desktop, web, or mobile hostable)
  workspace-fs/   # Local Node WorkspaceAdapter: safe paths, atomic save, watcher, search, XDG state, Omarchy theme
  git-diff/       # Local GitDiffAdapter: git working-tree stats & HEAD diff pairs
  review-store/   # Central ReviewStoreAdapter for line/range AI comments & prompt export
  shell/          # Electron desktop shell + fast Unix-socket/named-pipe `is` / `inkshine` CLI + SSH host routing
  host-server/    # Authenticated HTTP + SSE host server for Termux & remote access
android/          # Native Kotlin Android WebView shell (SAF + Termux + built-in SSH)
packaging/        # Isolated electron-builder configs and Arch Linux PKGBUILD
```

## Documentation

- [Features & Keyboard Shortcuts](docs/features.md)
- [Diff Review & AI Agent Workflow](docs/diff-review-and-ai.md)
- [Remote Hosts & Built-in SSH](docs/remote-hosts.md)
- [Android & Termux Guide](docs/android.md)
- [Architecture Overview](docs/architecture.md)
- [Development, Building & Packaging](docs/development.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md) · [Agent Guide](AGENTS.md)
- [Security Policy](SECURITY.md) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)

## License

[MIT](LICENSE)
