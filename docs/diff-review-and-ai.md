# Working with Diff Reviews & AI Coding Agents

**Inkshine** is built to sit beside terminal or desktop AI coding agents — such as **Claude Code**, **OpenAI Codex**, **OpenCode**, **T3 Code**, or **Antigravity** — so you can inspect changes visually, leave precise line-anchored feedback, and hand that feedback back cleanly without polluting your git repository.

---

## 1. Reviewing Working-Tree Changes

1. Open any git repository in Inkshine (`is .` or `Ctrl+Shift+O`).
2. Press **`Ctrl+Shift+G`** (or click the **Changes** tab in the sidebar).
3. The Changes panel lists every uncommitted change relative to `HEAD`:
   - **`M`** — Modified
   - **`A`** — Staged new file
   - **`D`** — Deleted
   - **`R`** — Renamed (diffs against the original `HEAD` path)
   - **`?`** — Untracked file
   - Per-file **`+added / -removed`** line counts update automatically when you save or when an agent modifies files on disk.
4. Click any file row to open it in the **Diff Viewer** (or hover and click **`✎`** to jump straight into editing the file).
5. Use the **Unified / Split** toggle in the diff header to switch between single-column unified diffs and side-by-side split diffs, and use the **`↑` / `↓`** hunk buttons to jump between changed blocks.

---

## 2. Leaving Line & Range Review Comments

### On a Git Diff
Inside the **Diff Viewer**:

- **Single-line comment:** Click any line in Unified or Split view to open the inline comment composer anchored to that line and side (`old` or `new`).
- **Multi-line range comment:** Click the starting line, then **`Shift+Click`** the ending line on the same side to select a range (e.g., `lines 42–51`).
- Type your feedback for the AI agent and press **`Ctrl+Enter`** (or click **Add Comment**).
- Comments render inline right underneath the anchored line and are summarized in the **Review** panel at the bottom of the sidebar. If an agent subsequently modifies the commented lines, a **`Target changed`** badge flags the comment for verification.

### On Any Regular File or Markdown Plan
- Select a line or range in any open workspace file and click **`+ Comment`** in the statusbar (or run **Review: Add Comment on Current Selection** from `Ctrl+Shift+P`).

### Managing Comments
- Filter the **Review** panel by **Open** or **All**.
- Click any comment in the sidebar to jump back to that file or diff.
- Click **Resolve** once the agent has addressed an item (or **Reopen** / **×** to delete).

---

## 3. Connecting with AI Agents

### Option A: Copy Review Prompt (`Copy Prompt`)

1. Click **Copy Prompt** in the **Review** panel header (or run **Review: Copy AI Review Prompt** from `Ctrl+Shift+P`).
2. Inkshine formats all **open** review comments into clean, line-anchored Markdown with quoted code excerpts:

```markdown
Please address the following review comments:

### `packages/ui/src/App.svelte` (lines 42–48)
> const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
> ...

Ensure trackpad gestures don't skip multiple tabs in a single swipe.
```

3. Paste directly into Claude Code, Codex, OpenCode, T3 Code, or Antigravity.

### Option B: Export Review File & Copy Path (`Export File`)

1. Click **Export File** in the **Review** panel header (or run **Review: Export Review File & Copy Path** from `Ctrl+Shift+P`).
2. Inkshine writes `~/.local/share/inkshine/reviews/<project-hash>/latest-review.md` and copies the absolute path to your clipboard so you can tell your agent: *"Address the review comments in `<path>`."*

### Zero-Pollution Storage (Where Reviews Live)

Review comments are stored centrally in XDG data rather than inside your repository:

```text
~/.local/share/inkshine/reviews/<16-char-sha256-of-project-root>/review.json
```

Because `review.json` uses a clean, versioned JSON schema (`ReviewComment` v1 with `filePath`, `startLine`, `endLine`, `side`, `excerpt`, `excerptHash`, `body`, `status`), external tools or future CLI/MCP integrations can read or resolve review items directly without ever dirtying `git status`.

---

## 4. Live Reload & Conflict Handling While Agents Edit

When an AI agent edits files on disk while you have them open in Inkshine:

- **Clean open tabs:** Silently reload in place while preserving your cursor and scroll position, flashing a subtle `↻` badge in the tab pill.
- **Dirty open tabs (you have unsaved edits):** Inkshine never overwrites your work. Instead, a non-blocking **Conflict Banner** appears at the top of the editor letting you choose **View Diff** (inline summary), **Full Diff** (opens the Unified/Split `DiffViewer`), **Reload From Disk**, or **Keep Mine**.
- **Atomic saves:** Every save from Inkshine writes to a temporary `.inktmp` file on the same filesystem, `fsync`s, and atomically renames into place so watching agents never observe half-written files.
- **External file creation/deletion:** The sidebar folder tree and Git Changes panel refresh automatically as agents add, modify, or delete files.
