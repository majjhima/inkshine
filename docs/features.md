# Features & Keyboard Shortcuts

## Editing & Markdown Modes

- **Three Markdown Modes (`Ctrl+Shift+M`):**
  - **Live (`wysiwyg`):** Rendered headings, emphasis, lists, task checkboxes, `==highlights==`, links, wikilinks, fenced code blocks (with top-left language/copy chip), tables, frontmatter, images, Mermaid diagrams, and KaTeX math. Moving the cursor into a line or block reveals its raw Markdown losslessly.
  - **Raw (`raw`):** Plain syntax-highlighted Markdown source with line numbers and code folding.
  - **Read (`reading`):** Read-only rendered view without editing cursors; plain clicks follow wikilinks.
- **Lossless Per-Row Tables:** Inactive rows render as aligned CSS Grid tables; moving into a row reveals only that row as raw Markdown so alignment (`:---:`) and whitespace are never corrupted.
- **KaTeX Math:** Supports inline math (`$E = mc^2$`) and single- or multi-line display math (`$$ ... $$`) with currency-safe parsing (e.g. `$5 and $10` stays plain text) and click/cursor-to-edit reveal.
- **Mermaid Diagrams & YAML Frontmatter:** Mermaid code fences render asynchronously to SVG with theme sync; YAML frontmatter folds into a clean summary chip.
- **Code Languages:** Automatic highlighting, line numbers, folding, bracket matching, and auto-close brackets across JS, TS, JSX, TSX, Svelte, HTML, CSS, JSON, YAML, TOML, XML, Python, Rust, Go, C/C++, Java, SQL, Shell, Dockerfile, and more.
- **Word Wrap Toggle (`Alt+Z` or topbar `WRAP` pill):** Toggle soft wrapping on/off; when disabled, long lines scroll horizontally with a horizontal scrollbar.
- **Optional Vim Mode:** Toggle via topbar `VIM` pill or Command Palette (`@replit/codemirror-vim`).

## Navigation, Files & Tabs

- **Fast CLI Launching (`is` / `inkshine`):** Open folders (`is .`) or individual files (`is plan.md`) with single-instance handoff. Requested CLI files open immediately before background tree indexing finishes. Passing a file that does not exist yet prompts for confirmation before creating it (showing the resolved existing workspace or new parent folder); canceling leaves the disk and known workspaces untouched and exits if Inkshine was launched for that file.
- **Folder Tree (`Ctrl+Shift+E`):**
  - Directories render collapsed by default with **Expand All (`⊞`)**, **Collapse All (`⊟`)**, **Refresh (`↻`)**, and **New File (`+`)** controls on the workspace header bar.
  - Inline create (root or inside any folder), inline rename (`✎`), and safe central-trash delete (`×`).
  - Automatic refresh and live-reload for both in-place and atomic rename-over-target external edits via a pruned, async filesystem watcher (ignores `.git`, `node_modules`, `.venv`, `dist`, `target`, caches, etc.), window-focus tab re-sync, and external deletion banners.
  - Bounded breadth-first walk safely handles large directories (like `$HOME`) and skips unreadable subdirectories without aborting.
- **Resizable Sidebar:** Drag the vertical divider between the sidebar and editor (160–520 px, persisted); double-click the divider to reset to default width (250 px).
- **Tab Bar:** Scroll the mouse wheel over the tab bar to cycle active tabs like Chrome. When tabs overflow the bar width, a compact **`▾ N`** overflow dropdown appears on the right to jump to or close any open tab without a horizontal scrollbar.
- **Image & SVG Viewer:** Clicking raster images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`) opens a read-only Image Viewer tab in Fit-to-Window mode with `−` / `+` / `100%` / `Fit` zoom controls, `Ctrl+Wheel` zoom, and dimension readout. Opening `.svg` files renders in Preview mode by default with a **`Preview | Raw`** toggle so you can edit the SVG XML source live. Non-image binary files are safely refused so they are never corrupted.
- **Clickable Links:** `Ctrl+Click` / `Cmd+Click` (or `Ctrl+Enter`) on Markdown links (`[label](target)`) or bare `https://` URLs opens external URLs in your default browser and relative local file links directly in Inkshine. In Reading mode, plain click opens links immediately.
- **Per-Tab Scroll Memory:** Each open tab remembers its own scroll position; newly opened tabs start at the top or scroll cleanly to their restored cursor instead of carrying over the previous tab's scroll offset.
- **Workspace Selector (`Ctrl+Shift+O`):** Browse recent workspaces sorted by Last Visited or Name; click a row to open in the current window, or use `New window` / `Forget`.

## Search, Wikilinks & Backlinks

- **In-File Find & Replace (`Ctrl+F`):** Custom theme-matched panel with Next/Prev/All, Case (`Aa`), Regex (`.*`), Whole Word (`ab`), Replace, and an inline Clear (`×`) button.
- **Folder-Wide Search (`Ctrl+Shift+F`):** Powered by `ripgrep` (`rg`) with a pure Node fallback, match previews, case-sensitivity toggle (`Aa`), jump-to-line, and an inline Clear (`×`) button.
- **Wikilinks (`[[note]]` / `[[note|alias]]`):** `[[` autocomplete, resolved vs. missing styling, `Ctrl+Click` or `Ctrl+Enter` to open (or create a missing note; media links are never created as `.md` notes).
- **Opt-In Backlinks:** Disabled by default for fast startup on large folders. Enable via Command Palette → **View: Enable Backlinks**.

## Git Changes & AI Diff Review

- **Working-Tree Changes (`Ctrl+Shift+G`):** Inspect modified, staged, deleted, renamed, and untracked files with `+N / -M` stats, Unified and Split diff views, inline line/range comments, and one-click AI review prompt export. See [diff-review-and-ai.md](diff-review-and-ai.md) for the complete workflow.

## Remote Hosts & Mobile

- **Built-in SSH & Remote Connections (`Ctrl+Shift+P` → Host: Remote Connections & SSH…):** Connect any desktop window or Android session to a remote machine running `inkshine-host` over built-in SSH (with TOFU `known_hosts`, key import, and `~/.ssh/config` `ProxyJump` support), HTTPS (Tailscale Serve), or manual SSH tunnels. Remote access is opt-in and confined to host-configured allowed folders. See [remote-hosts.md](remote-hosts.md).
- **Android & Termux (`android/`):** Standalone mobile editing over Storage Access Framework (SAF) folders, on-device Termux loopback host (`git` + `rg` + live reload), collapsible overlay drawer, and soft-keyboard accessory toolbar. See [android.md](android.md).

## Themes, Saving & About

- **Options / Settings (`Ctrl+Shift+,`):** Click the gear button in the topbar, click the theme name in the statusbar, or run **`Ctrl+Shift+P` → Preferences: Options / Settings…** to configure appearance (theme picker, font size, sidebar visibility & width), editor defaults (Markdown mode, word wrap, Vim mode, backlinks), autosave & delay presets, and jump straight to **Host & Storage** or **About Inkshine**.
- **Themes:** Visual theme picker in Options with live [Omarchy](https://omarchy.org/) desktop theme sync (`colors.toml`) on Linux, **System** (follows OS dark/light preference live), and built-in **Dark** / **Light** palettes. Also switchable via Command Palette.
- **Autosave & Hot Exit:** Autosave is on by default (toggleable in the statusbar or Command Palette). Unsaved buffers, tab order, and cursor positions persist centrally in `~/.local/share/inkshine/hot-exit.json`.
- **Trailing Newline on Save:** Non-empty files automatically end with a trailing newline before saving (preserving LF vs. CRLF line endings, and using the platform default line ending for single-line files). Opening files or switching modes still performs zero-byte mutation.
- **Line-Ending Normalization (`LF` / `CRLF` / `Mixed`):** The statusbar distinguishes `LF`, `CRLF`, and `Mixed` line endings, and displays a yellow warning badge (`⚠ Mixed`, `⚠ CRLF` on Linux/macOS/Android, or `⚠ LF` on Windows) whenever a file has mixed line endings or line endings that are non-standard for the current OS (warnings remain visible even on narrow/compact screens). Clicking a warning normalizes the active file to the current system's standard line ending; clicking a standard `LF` / `CRLF` indicator switches to the opposite ending. You can also run Command Palette (`Ctrl+Shift+P` → **File: Normalize Line Endings to Linux (LF)** or **File: Normalize Line Endings to Windows (CRLF)**) to normalize mixed line endings and bare CRs. Each file's chosen ending is remembered centrally in `settings.json` so subsequent edits and pastes keep using it without polluting the repository, while existing multi-line LF/CRLF files always preserve their actual on-disk endings when opened.
- **About & Version Info:** Click the version (`v<version>`) in the statusbar or run **`Ctrl+Shift+P` → Help: About Inkshine** to view the installed version, platform, runtime versions, license, and project links, or copy version info to the clipboard.

---

## Keyboard Shortcuts

All primary app shortcuts are designed to have **zero conflicts** with Vim, CodeMirror 6, and Electron. On macOS, use `Cmd` in place of `Ctrl` (for example `Cmd+S`, `Cmd+Shift+P`, and `Cmd+W`).

| Shortcut | Action |
|---|---|
| `Ctrl+S` | Save active file |
| `Ctrl+Shift+P` | Command Palette |
| `Ctrl+Shift+,` | Open Options / Settings *(macOS menu also provides `Cmd+,`)* |
| `Ctrl+P` | Quick Open file *(yields to Vim inside editor)* |
| `Ctrl+Shift+B` | Toggle Sidebar |
| `Ctrl+Shift+E` | Show Files in Sidebar |
| `Ctrl+Shift+F` | Search in Folder |
| `Ctrl+Shift+G` | Show Git Changes in Sidebar |
| `Ctrl+Shift+O` | Switch / Open Workspace |
| `Ctrl+Shift+M` | Cycle Markdown Mode (Live → Raw → Read) |
| `Ctrl+Shift+N` | New File in Workspace *(also `Ctrl+N` outside Vim)* |
| `Ctrl+Shift+W` | Close Active Tab *(also `Ctrl+W` outside Vim)* |
| `Ctrl+F` | Find & Replace in Active File |
| `Alt+Z` | Toggle Word Wrap |
| `Alt+Left` / `Alt+Right` | Navigate Back / Forward across sections and files |
| `Ctrl+Enter` / `Ctrl+Click` | Open Link / Section / Wikilink (plain click in Reading mode) |
| `Alt+Enter` | Reveal Adjacent Folded Block (Frontmatter / Mermaid / Math / Image) |
