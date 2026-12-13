import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import type { ExternalFileEvent, Unsubscribe } from "@inkshine/contracts";
import { DEFAULT_IGNORED_DIRS } from "./fs-ops.ts";
import { canonicalizePath } from "./paths.ts";

const OWN_WRITE_GRACE_MS = 450;
const DEBOUNCE_MS = 80;
const MAX_WATCH_DIRS = 256;
const MAX_WATCH_DEPTH = 10;

interface PendingDebounce {
  timer: ReturnType<typeof setTimeout>;
  sawRename: boolean;
  isTreeChange: boolean;
}

export class WorkspaceWatcher {
  private readonly ownWrites = new Map<string, number>();
  private readonly listeners = new Set<(event: ExternalFileEvent) => void>();
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly debounceTimers = new Map<string, PendingDebounce>();
  private readonly roots = new Set<string>();
  private readonly knownEntries = new Set<string>();
  private generation = 0;

  markOwnWrite(absPath: string): void {
    const canonical = canonicalizePath(absPath);
    this.ownWrites.set(canonical, Date.now() + OWN_WRITE_GRACE_MS);
    this.knownEntries.add(canonical);
  }

  onEvent(listener: (event: ExternalFileEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  watchRoot(rootDir: string): void {
    const resolved = canonicalizePath(rootDir);
    this.roots.add(resolved);
    // Seed existing root entries before attaching the watcher so atomic rename-over-target
    // emits "changed" while files created after watchRoot returns still emit "created".
    this.seedDirEntriesSync(resolved);
    // Attach the root synchronously so top-level events work immediately, then walk subdirs async
    // so opening a large folder like $HOME never blocks window creation.
    this.attachDir(resolved, 0);
    const gen = this.generation;
    void this.attachSubdirsAsync(resolved, 0, gen);
  }

  private seedDirEntriesSync(dir: string): void {
    try {
      const entries = fs.readdirSync(dir);
      for (const name of entries) {
        if (name.endsWith(".inktmp") || DEFAULT_IGNORED_DIRS.has(name)) continue;
        const abs = path.join(dir, name);
        if (!this.debounceTimers.has(abs)) {
          this.knownEntries.add(abs);
        }
      }
    } catch {
      // Unreadable or vanished directory
    }
  }

  private forgetEntry(abs: string): void {
    this.knownEntries.delete(abs);
    const prefix = `${abs}${path.sep}`;
    for (const entry of [...this.knownEntries]) {
      if (entry.startsWith(prefix)) {
        this.knownEntries.delete(entry);
      }
    }
  }

  private async attachSubdirsAsync(
    startDir: string,
    startDepth: number,
    gen: number,
  ): Promise<void> {
    const queue: Array<{ dir: string; depth: number }> = [{ dir: startDir, depth: startDepth }];

    while (queue.length > 0) {
      if (gen !== this.generation) return;
      const current = queue.shift();
      if (!current || current.depth > MAX_WATCH_DEPTH) continue;

      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(current.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      if (gen !== this.generation) return;

      for (const entry of entries) {
        if (entry.name.endsWith(".inktmp") || DEFAULT_IGNORED_DIRS.has(entry.name)) continue;
        const child = path.join(current.dir, entry.name);
        if (current.dir !== startDir && !this.debounceTimers.has(child)) {
          this.knownEntries.add(child);
        }
        if (!entry.isDirectory()) continue;
        if (
          current.depth < MAX_WATCH_DEPTH &&
          this.watchers.size < MAX_WATCH_DIRS &&
          !this.watchers.has(child)
        ) {
          this.attachDir(child, current.depth + 1);
          queue.push({ dir: child, depth: current.depth + 1 });
        }
      }
    }
  }

  private attachDir(dir: string, depth: number): void {
    if (this.watchers.has(dir) || this.watchers.size >= MAX_WATCH_DIRS) return;
    try {
      const watcher = fs.watch(dir, { persistent: false }, (eventType, filename) => {
        if (!filename) {
          this.scheduleEvent(dir, true, true);
          return;
        }
        const name = filename.toString();
        if (name.endsWith(".inktmp") || DEFAULT_IGNORED_DIRS.has(name)) return;

        const abs = path.join(dir, name);
        const suppressUntil = this.ownWrites.get(abs) ?? 0;
        if (Date.now() < suppressUntil) return;

        const isRename = eventType === "rename";
        if (isRename) {
          this.syncSubdirWatcher(abs, depth + 1);
        }
        this.scheduleEvent(abs, isRename, false);
      });

      watcher.on("error", () => {
        this.dropWatch(dir);
      });
      this.watchers.set(dir, watcher);
    } catch {
      // Unwatchable directory (permissions, limit, or vanished)
    }
  }

  private syncSubdirWatcher(abs: string, childDepth: number): void {
    try {
      const stat = fs.lstatSync(abs);
      if (stat.isDirectory()) {
        this.seedDirEntriesSync(abs);
        this.attachDir(abs, childDepth);
        void this.attachSubdirsAsync(abs, childDepth, this.generation);
      }
    } catch {
      // Entry vanished: close any watches rooted at or beneath `abs`
      this.forgetEntry(abs);
      const prefix = `${abs}${path.sep}`;
      for (const watchedDir of [...this.watchers.keys()]) {
        if (watchedDir === abs || watchedDir.startsWith(prefix)) {
          this.dropWatch(watchedDir);
        }
      }
    }
  }

  private dropWatch(dir: string): void {
    const w = this.watchers.get(dir);
    if (!w) return;
    this.watchers.delete(dir);
    try {
      w.close();
    } catch {
      // Already closed
    }
  }

  private scheduleEvent(abs: string, isRename: boolean, isTreeChange: boolean): void {
    const prev = this.debounceTimers.get(abs);
    // Preserve structural ("rename") and tree-change priority: create + write emits rename then change within ms.
    const sawRename = Boolean(prev?.sawRename || isRename);
    const sawTreeChange = Boolean(prev?.isTreeChange || isTreeChange);
    if (prev) clearTimeout(prev.timer);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(abs);
      let kind: ExternalFileEvent["kind"];
      if (sawTreeChange || this.roots.has(abs)) {
        kind = "tree-changed";
      } else if (sawRename) {
        if (fs.existsSync(abs)) {
          if (this.knownEntries.has(abs)) {
            kind = "changed";
          } else {
            this.knownEntries.add(abs);
            kind = "created";
          }
        } else {
          this.forgetEntry(abs);
          kind = "deleted";
        }
      } else {
        if (fs.existsSync(abs)) {
          this.knownEntries.add(abs);
        }
        kind = "changed";
      }
      this.emit({ kind, filePath: abs });
    }, DEBOUNCE_MS);

    this.debounceTimers.set(abs, { timer, sawRename, isTreeChange: sawTreeChange });
  }

  close(): void {
    this.generation += 1;
    for (const pending of this.debounceTimers.values()) clearTimeout(pending.timer);
    this.debounceTimers.clear();
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        // Ignore close failure
      }
    }
    this.watchers.clear();
    this.roots.clear();
    this.knownEntries.clear();
    this.ownWrites.clear();
  }

  private emit(event: ExternalFileEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
