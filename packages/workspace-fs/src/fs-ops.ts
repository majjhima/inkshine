import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type AppError,
  type ContentHash,
  type DocumentSnapshot,
  type FileStat,
  type FileTreeNode,
  type Result,
  err,
  ok,
} from "@inkshine/contracts";
import { confinePath } from "./paths.ts";

export const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "target",
  "build",
  ".vite",
  ".next",
  "__pycache__",
  ".venv",
  "venv",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".cache",
  ".local",
  ".cargo",
  ".rustup",
  ".npm",
  ".pnpm-store",
  ".mozilla",
  ".steam",
  ".var",
  ".t3",
  ".Trash",
  ".Trash-1000",
]);

export function sha256Hex(content: string): ContentHash {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex") as ContentHash;
}

export async function readFileSnapshot(
  filePath: string,
  rootDir?: string | null,
): Promise<Result<DocumentSnapshot, AppError>> {
  const safePath = rootDir ? await confinePath(rootDir, filePath) : ok(path.resolve(filePath));
  if (!safePath.ok) return safePath;

  try {
    const [content, stat] = await Promise.all([
      fs.readFile(safePath.value, "utf8"),
      fs.stat(safePath.value),
    ]);
    return ok({
      filePath: safePath.value,
      content,
      hash: sha256Hex(content),
      mtimeMs: stat.mtimeMs,
    });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") {
      return err({ _tag: "NotFoundError", path: safePath.value });
    }
    return err({ _tag: "IoError", path: safePath.value, cause: String(cause) });
  }
}

export async function statWorkspaceFile(
  filePath: string,
  rootDir?: string | null,
): Promise<Result<FileStat, AppError>> {
  const safePath = rootDir ? await confinePath(rootDir, filePath) : ok(path.resolve(filePath));
  if (!safePath.ok) return safePath;

  try {
    const stat = await fs.stat(safePath.value);
    if (!stat.isFile()) {
      return err({ _tag: "NotFoundError", path: safePath.value });
    }
    return ok({
      filePath: safePath.value,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ino: stat.ino,
    });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") {
      return err({ _tag: "NotFoundError", path: safePath.value });
    }
    return err({ _tag: "IoError", path: safePath.value, cause: String(cause) });
  }
}

export async function writeFileAtomic(
  filePath: string,
  content: string,
  expectedHash: ContentHash | null,
  options?: {
    readonly rootDir?: string | null;
    readonly mode?: number;
    readonly onOwnWrite?: (absPath: string) => void;
  },
): Promise<Result<{ readonly hash: ContentHash; readonly mtimeMs: number }, AppError>> {
  const safePath = options?.rootDir
    ? await confinePath(options.rootDir, filePath, { disallowRoot: true })
    : ok(path.resolve(filePath));
  if (!safePath.ok) return safePath;
  const target = safePath.value;

  const existing = await readFileSnapshot(target);
  let existingMode: number | undefined;
  if (existing.ok) {
    if (expectedHash !== null && existing.value.hash !== expectedHash) {
      return err({
        _tag: "ConflictError",
        path: target,
        expectedHash,
        actualHash: existing.value.hash,
        diskContent: existing.value.content,
      });
    }
    const existingStat = await fs.stat(target).catch(() => null);
    if (existingStat) existingMode = existingStat.mode & 0o7777;
  } else if (existing.error._tag !== "NotFoundError") {
    return existing;
  }

  const targetMode = options?.mode ?? existingMode;
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${crypto.randomUUID()}.inktmp`);
  try {
    await fs.mkdir(dir, { recursive: true });
    options?.onOwnWrite?.(target);
    const handle = await fs.open(tmp, "wx", targetMode ?? 0o666);
    try {
      await handle.writeFile(content, "utf8");
      if (targetMode !== undefined && process.platform !== "win32") {
        await handle.chmod(targetMode);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, target);
    const stat = await fs.stat(target);
    return ok({ hash: sha256Hex(content), mtimeMs: stat.mtimeMs });
  } catch (cause) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    return err({ _tag: "IoError", path: target, cause: String(cause) });
  }
}

export async function createFileExclusive(
  filePath: string,
  initialContent = "",
  rootDir?: string | null,
): Promise<Result<DocumentSnapshot, AppError>> {
  const safePath = rootDir
    ? await confinePath(rootDir, filePath, { disallowRoot: true })
    : ok(path.resolve(filePath));
  if (!safePath.ok) return safePath;
  const target = safePath.value;

  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const handle = await fs.open(target, "wx");
    try {
      await handle.writeFile(initialContent, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    const stat = await fs.stat(target);
    return ok({
      filePath: target,
      content: initialContent,
      hash: sha256Hex(initialContent),
      mtimeMs: stat.mtimeMs,
    });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === "EEXIST") {
      return err({
        _tag: "ConflictError",
        path: target,
        expectedHash: "<create-only>",
        actualHash: "<exists>",
      });
    }
    return err({ _tag: "IoError", path: target, cause: String(cause) });
  }
}

export async function renameConfinedPath(
  oldPath: string,
  newPath: string,
  rootDir?: string | null,
): Promise<Result<{ readonly path: string }, AppError>> {
  const safeOld = rootDir
    ? await confinePath(rootDir, oldPath, { disallowRoot: true })
    : ok(path.resolve(oldPath));
  if (!safeOld.ok) return safeOld;
  const safeNew = rootDir
    ? await confinePath(rootDir, newPath, { disallowRoot: true })
    : ok(path.resolve(newPath));
  if (!safeNew.ok) return safeNew;

  try {
    if (safeOld.value !== safeNew.value) {
      const destStat = await fs.lstat(safeNew.value).catch(() => null);
      if (destStat) {
        const oldStat = await fs.lstat(safeOld.value).catch(() => null);
        // Allow case-only renames referencing the same inode on case-insensitive filesystems.
        const isSameInode =
          oldStat !== null &&
          oldStat.ino !== 0 &&
          oldStat.dev === destStat.dev &&
          oldStat.ino === destStat.ino;
        if (!isSameInode) {
          return err({
            _tag: "ConflictError",
            path: safeNew.value,
            expectedHash: "<rename-dest>",
            actualHash: "<exists>",
          });
        }
      }
    }
    await fs.mkdir(path.dirname(safeNew.value), { recursive: true });
    await fs.rename(safeOld.value, safeNew.value);
    return ok({ path: safeNew.value });
  } catch (cause) {
    return err({ _tag: "IoError", path: safeOld.value, cause: String(cause) });
  }
}

export async function movePathToCentralTrash(
  targetPath: string,
  trashDir: string,
  rootDir?: string | null,
): Promise<Result<void, AppError>> {
  const safeTarget = rootDir
    ? await confinePath(rootDir, targetPath, { disallowRoot: true })
    : ok(path.resolve(targetPath));
  if (!safeTarget.ok) return safeTarget;

  try {
    await fs.mkdir(trashDir, { recursive: true });
    const stamped = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${path.basename(safeTarget.value)}`;
    const dest = path.join(trashDir, stamped);
    try {
      await fs.rename(safeTarget.value, dest);
    } catch (renameErr) {
      if ((renameErr as NodeJS.ErrnoException)?.code === "EXDEV") {
        await fs.cp(safeTarget.value, dest, { recursive: true, verbatimSymlinks: true });
        await fs.rm(safeTarget.value, { recursive: true, force: true });
      } else {
        throw renameErr;
      }
    }
    return ok(undefined);
  } catch (cause) {
    return err({ _tag: "IoError", path: safeTarget.value, cause: String(cause) });
  }
}

interface MutableTreeNode {
  readonly name: string;
  readonly path: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory";
  children?: MutableTreeNode[];
}

function sortTreeNodes(nodes: MutableTreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

const DEFAULT_MAX_TREE_ENTRIES = 5000;

/**
 * Breadth-first bounded directory walk so top-level entries always appear immediately
 * and huge directories like $HOME never stall the UI or exhaust memory.
 */
async function buildTreeBreadthFirst(
  rootDir: string,
  maxDepth: number,
  maxEntries: number,
): Promise<FileTreeNode[]> {
  const rootChildren: MutableTreeNode[] = [];
  const queue: Array<{ dir: string; depth: number; target: MutableTreeNode[] }> = [
    { dir: rootDir, depth: 0, target: rootChildren },
  ];
  let totalEntries = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;

    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch (cause) {
      // One unreadable or vanished subdirectory (e.g. root-owned Docker mount) must not abort the workspace tree.
      if (current.depth > 0) continue;
      throw cause;
    }

    for (const entry of entries) {
      if (entry.name.endsWith(".inktmp")) continue;
      if (entry.isDirectory() && DEFAULT_IGNORED_DIRS.has(entry.name)) continue;

      const abs = path.join(current.dir, entry.name);
      const rel = path.relative(rootDir, abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        const children: MutableTreeNode[] = [];
        current.target.push({
          name: entry.name,
          path: abs,
          relativePath: rel,
          kind: "directory",
          children,
        });
        totalEntries += 1;
        if (current.depth < maxDepth && totalEntries < maxEntries) {
          queue.push({ dir: abs, depth: current.depth + 1, target: children });
        }
      } else if (entry.isFile()) {
        current.target.push({
          name: entry.name,
          path: abs,
          relativePath: rel,
          kind: "file",
        });
        totalEntries += 1;
      }

      // Always finish reading depth-0 completely; enforce entry budget on nested levels.
      if (current.depth > 0 && totalEntries >= maxEntries) break;
    }

    sortTreeNodes(current.target);
    if (current.depth > 0 && totalEntries >= maxEntries) break;
  }

  return rootChildren;
}

export function flattenTreeFiles(nodes: readonly FileTreeNode[]): string[] {
  const files: string[] = [];
  const walk = (items: readonly FileTreeNode[]) => {
    for (const node of items) {
      if (node.kind === "file") files.push(node.path);
      else if (node.children) walk(node.children);
    }
  };
  walk(nodes);
  return files;
}

export async function listWorkspaceTree(
  rootDir: string,
  maxDepth = 10,
  maxEntries = DEFAULT_MAX_TREE_ENTRIES,
): Promise<Result<readonly FileTreeNode[], AppError>> {
  try {
    const resolved = await fs.realpath(rootDir);
    const tree = await buildTreeBreadthFirst(resolved, maxDepth, maxEntries);
    return ok(tree);
  } catch (cause) {
    return err({ _tag: "IoError", path: rootDir, cause: String(cause) });
  }
}

export async function listAllWorkspaceFiles(
  rootDir: string,
): Promise<Result<readonly string[], AppError>> {
  const treeRes = await listWorkspaceTree(rootDir);
  if (!treeRes.ok) return treeRes;
  return ok(flattenTreeFiles(treeRes.value));
}
