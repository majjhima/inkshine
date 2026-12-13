import {
  type ContentHash,
  DEFAULT_SETTINGS,
  type EditorSettings,
  type FileTreeNode,
  type InkshineHostBridge,
  type ReviewComment,
  type ThemePalette,
  err,
  ok,
  parseWikilinks,
  resolveWikilink,
} from "@inkshine/contracts";

const WEB_DARK: ThemePalette = {
  name: "Inkshine Dark",
  mode: "dark",
  background: "#181a1f",
  surface: "#21252b",
  surfaceElevated: "#2c313c",
  border: "#343a46",
  foreground: "#dcdfe4",
  mutedForeground: "#8b93a2",
  accent: "#61afef",
  selection: "#3e4451",
  red: "#e06c75",
  yellow: "#e5c07b",
  green: "#98c379",
  cyan: "#56b6c2",
  blue: "#61afef",
  magenta: "#c678dd",
  orange: "#d19a66",
};

function simpleHash(text: string): ContentHash {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0") as ContentHash;
}

/**
 * Pure in-memory host bridge used when running `packages/ui` standalone in a browser
 * (dev mode or web tests without Electron).
 */
export function createBrowserDemoBridge(): InkshineHostBridge {
  const files = new Map<string, string>([
    [
      "/demo/README.md",
      `---
title: Welcome to Inkshine
status: active
---

# Welcome to Inkshine

A fast, lightweight **Markdown** and \`code\` editor built for AI-assisted projects.

- [x] Viewport-scoped CodeMirror 6 live preview
- [x] Zero-byte mutation across Raw / Reading / WYSIWYG modes
- [ ] Review AI diffs and comments (M3)

| Feature | Mode | Status |
| :--- | :---: | ---: |
| Live Preview | WYSIWYG | Ready |
| Code Files | Raw | Ready |
`,
    ],
    [
      "/demo/src/example.ts",
      "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
    ],
  ]);

  let currentSettings: EditorSettings = { ...DEFAULT_SETTINGS };
  let reviewComments: ReviewComment[] = [];
  const demoOriginalReadme = "# Welcome to Inkshine\n\nA fast Markdown editor.\n";

  const buildTree = (): FileTreeNode[] =>
    [...files.keys()].sort().map((abs) => ({
      name: abs.split("/").pop() ?? abs,
      path: abs,
      relativePath: abs.replace(/^\/demo\//, ""),
      kind: "file",
    }));

  return {
    initialContext: {
      windowKey: "browser-demo",
      workspaceRoot: "/demo",
      initialFiles: ["/demo/README.md"],
    },
    workspace: {
      async getWorkspaceRoot() {
        return "/demo";
      },
      async listTree() {
        return ok(buildTree());
      },
      async listAllFiles() {
        return ok([...files.keys()].sort());
      },
      async readFile(filePath) {
        const content = files.get(filePath);
        if (content === undefined) return err({ _tag: "NotFoundError", path: filePath });
        return ok({ filePath, content, hash: simpleHash(content), mtimeMs: Date.now() });
      },
      async statFile(filePath) {
        const content = files.get(filePath);
        if (content === undefined) return err({ _tag: "NotFoundError", path: filePath });
        return ok({ filePath, size: content.length, mtimeMs: 0 });
      },
      async writeFile(filePath, content, expectedHash) {
        const prev = files.get(filePath);
        if (prev !== undefined && expectedHash !== null && simpleHash(prev) !== expectedHash) {
          return err({
            _tag: "ConflictError",
            path: filePath,
            expectedHash,
            actualHash: simpleHash(prev),
            diskContent: prev,
          });
        }
        files.set(filePath, content);
        return ok({ hash: simpleHash(content), mtimeMs: Date.now() });
      },
      async createFile(filePath, initialContent = "") {
        if (files.has(filePath)) {
          return err({
            _tag: "ConflictError",
            path: filePath,
            expectedHash: "<create-only>",
            actualHash: "<exists>",
          });
        }
        files.set(filePath, initialContent);
        return ok({
          filePath,
          content: initialContent,
          hash: simpleHash(initialContent),
          mtimeMs: Date.now(),
        });
      },
      async renamePath(oldPath, newPath) {
        const content = files.get(oldPath);
        if (content === undefined) return err({ _tag: "NotFoundError", path: oldPath });
        files.delete(oldPath);
        files.set(newPath, content);
        return ok({ path: newPath });
      },
      async trashPath(targetPath) {
        files.delete(targetPath);
        return ok(undefined);
      },
      async searchInFolder(_root, query, opts) {
        const q = opts?.caseSensitive ? query : query.toLowerCase();
        const matches = [];
        for (const [filePath, content] of files.entries()) {
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i] ?? "";
            const hay = opts?.caseSensitive ? line : line.toLowerCase();
            const idx = hay.indexOf(q);
            if (idx >= 0) {
              matches.push({
                filePath,
                relativePath: filePath.replace(/^\/demo\//, ""),
                line: i + 1,
                column: idx + 1,
                preview: line.trimEnd(),
              });
            }
          }
        }
        return ok(matches);
      },
      async listBacklinks(root, target) {
        const all = [...files.keys()];
        const out = [];
        for (const [filePath, content] of [...files.entries()].sort(([a], [b]) =>
          a < b ? -1 : 1,
        )) {
          if (filePath === target) continue;
          for (const ref of parseWikilinks(content)) {
            if (resolveWikilink(ref.target, all, root) !== target) continue;
            const lineStart = content.lastIndexOf("\n", ref.from - 1) + 1;
            const lineEnd = content.indexOf("\n", ref.from);
            out.push({
              filePath,
              line: content.slice(0, ref.from).split("\n").length,
              text: content
                .slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
                .trim()
                .slice(0, 200),
            });
          }
        }
        return ok(out);
      },
      onExternalEvent() {
        return () => undefined;
      },
      resolveAssetUrl(_docPath, rel) {
        return rel;
      },
    },
    settings: {
      async loadSettings() {
        return ok(currentSettings);
      },
      async saveSettings(next) {
        currentSettings = next;
        return ok(next);
      },
      async loadWindowSession() {
        return ok(null);
      },
      async saveWindowSession() {
        return ok(undefined);
      },
    },
    theme: {
      async getActivePalette() {
        return WEB_DARK;
      },
      onPaletteChange() {
        return () => undefined;
      },
    },
    windowControls: {
      platform: "web",
      async minimize() {},
      async toggleMaximize() {},
      async close() {},
      async openFolderDialog() {
        return null;
      },
      async openFileDialog() {
        return null;
      },
      async openExternalUrl(url) {
        if (/^(https?:|mailto:)/i.test(url)) {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      },
      onOpenPathsRequest() {
        return () => undefined;
      },
      onFlushRequest() {
        return () => undefined;
      },
      async listKnownWorkspaces() {
        return ok([{ path: "/demo", lastOpenedAt: Date.now(), exists: true }]);
      },
      async forgetKnownWorkspace() {
        return ok(undefined);
      },
      async openWorkspace(folderPath) {
        return folderPath === "/demo" ? ok(null) : err({ _tag: "NotFoundError", path: folderPath });
      },
    },
    gitDiff: {
      async isGitRepo() {
        return true;
      },
      async getWorkingTreeStats() {
        return ok([
          { filePath: "README.md", status: "M", staged: false, added: 15, removed: 1 },
          { filePath: "src/example.ts", status: "?", staged: false, added: 3, removed: 0 },
        ]);
      },
      async getFileDiffPair(_root, filePath) {
        const key = filePath.startsWith("/demo/") ? filePath : `/demo/${filePath}`;
        return ok({
          original: key === "/demo/README.md" ? demoOriginalReadme : "",
          modified: files.get(key) ?? "",
        });
      },
    },
    reviewStore: {
      async listComments() {
        return ok([...reviewComments]);
      },
      async addComment(projectRoot, input) {
        const now = new Date().toISOString();
        const comment: ReviewComment = {
          ...input,
          id: `demo-${reviewComments.length + 1}-${Date.now()}`,
          schemaVersion: 1,
          projectRoot,
          excerptHash: simpleHash(input.excerpt),
          status: "open",
          createdAt: now,
          updatedAt: now,
        };
        reviewComments = [...reviewComments, comment];
        return ok(comment);
      },
      async setStatus(_projectRoot, commentId, status) {
        let updated: ReviewComment | null = null;
        reviewComments = reviewComments.map((c) => {
          if (c.id !== commentId) return c;
          updated = { ...c, status, updatedAt: new Date().toISOString() };
          return updated;
        });
        return updated ? ok(updated) : err({ _tag: "NotFoundError", path: commentId });
      },
      async deleteComment(_projectRoot, commentId) {
        reviewComments = reviewComments.filter((c) => c.id !== commentId);
        return ok(undefined);
      },
      async exportPrompt(_projectRoot, filePath) {
        const open = reviewComments.filter(
          (c) => c.status === "open" && (!filePath || c.filePath === filePath),
        );
        if (open.length === 0) return ok("No open review comments.");
        const blocks = open.map((c) => {
          const lines =
            c.startLine === c.endLine ? `line ${c.startLine}` : `lines ${c.startLine}–${c.endLine}`;
          const quoted = c.excerpt
            .split(/\r?\n/)
            .map((l) => `> ${l}`)
            .join("\n");
          return `### \`${c.filePath}\` (${lines})\n${quoted}\n\n${c.body}`;
        });
        return ok(`Please address the following review comments:\n\n${blocks.join("\n\n")}\n`);
      },
      async exportReviewFile(_projectRoot, filePath) {
        const open = reviewComments.filter(
          (c) => c.status === "open" && (!filePath || c.filePath === filePath),
        );
        const markdown =
          open.length === 0
            ? "No open review comments."
            : `Please address the following review comments:\n\n${open
                .map((c) => `### \`${c.filePath}\` (line ${c.startLine})\n${c.body}`)
                .join("\n\n")}\n`;
        return ok({ filePath: "/demo/.inkshine/latest-review.md", markdown });
      },
    },
  };
}
