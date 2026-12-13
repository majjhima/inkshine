import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type AppError,
  DEFAULT_SETTINGS,
  type EditorSettings,
  EditorSettingsSchema,
  type HotExitState,
  HotExitStateSchema,
  type HotExitWindow,
  HotExitWindowSchema,
  type KnownWorkspace,
  KnownWorkspacesFileSchema,
  type Result,
  err,
  ok,
} from "@inkshine/contracts";
import * as v from "valibot";
import { writeFileAtomic } from "./fs-ops.ts";
import { type AppDirectories, resolveAppDirectories } from "./paths.ts";

export class CentralSettingsStore {
  private readonly dirs: AppDirectories;
  private readonly hotExitFileName: string;
  // Serializes writes of known-workspaces.json, hot-exit.json, and settings.json so concurrent writers don't drop entries or reorder state
  private knownQueue: Promise<unknown> = Promise.resolve();
  private hotExitQueue: Promise<unknown> = Promise.resolve();
  private settingsQueue: Promise<unknown> = Promise.resolve();

  constructor(
    dirs: AppDirectories = resolveAppDirectories(),
    options?: { readonly hotExitFileName?: string },
  ) {
    this.dirs = dirs;
    this.hotExitFileName = options?.hotExitFileName ?? "hot-exit.json";
  }

  private get settingsPath(): string {
    return path.join(this.dirs.config, "settings.json");
  }

  private get hotExitPath(): string {
    return path.join(this.dirs.data, this.hotExitFileName);
  }

  private get knownWorkspacesPath(): string {
    return path.join(this.dirs.data, "known-workspaces.json");
  }

  /** Missing, corrupt or invalid file reads as an empty list; only real IO failures are errors. */
  async loadKnownWorkspaces(): Promise<Result<KnownWorkspace[], AppError>> {
    let raw: string;
    try {
      raw = await fs.readFile(this.knownWorkspacesPath, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") return ok([]);
      return err({ _tag: "IoError", path: this.knownWorkspacesPath, cause: String(cause) });
    }
    try {
      const parsed = v.safeParse(KnownWorkspacesFileSchema, JSON.parse(raw));
      return ok(parsed.success ? [...parsed.output.workspaces] : []);
    } catch {
      return ok([]);
    }
  }

  rememberWorkspace(folderPath: string, now = Date.now()): Promise<Result<void, AppError>> {
    const abs = path.resolve(folderPath);
    return this.updateKnownWorkspaces((list) => [
      { path: abs, lastOpenedAt: now },
      ...list.filter((w) => w.path !== abs),
    ]);
  }

  forgetWorkspace(folderPath: string): Promise<Result<void, AppError>> {
    const abs = path.resolve(folderPath);
    return this.updateKnownWorkspaces((list) => list.filter((w) => w.path !== abs));
  }

  private updateKnownWorkspaces(
    change: (list: KnownWorkspace[]) => KnownWorkspace[],
  ): Promise<Result<void, AppError>> {
    const run = this.knownQueue.then(async (): Promise<Result<void, AppError>> => {
      const loaded = await this.loadKnownWorkspaces();
      if (!loaded.ok) return loaded;
      const next = { schemaVersion: 1, workspaces: change(loaded.value) };
      const writeRes = await writeFileAtomic(
        this.knownWorkspacesPath,
        `${JSON.stringify(next, null, 2)}\n`,
        null,
        { mode: 0o600 },
      );
      return writeRes.ok ? ok(undefined) : writeRes;
    });
    this.knownQueue = run;
    return run;
  }

  async loadSettings(): Promise<Result<EditorSettings, AppError>> {
    try {
      const raw = await fs.readFile(this.settingsPath, "utf8");
      const parsed = v.safeParse(EditorSettingsSchema, JSON.parse(raw));
      if (!parsed.success) {
        return ok(DEFAULT_SETTINGS);
      }
      return ok(parsed.output);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") {
        return ok(DEFAULT_SETTINGS);
      }
      return err({ _tag: "IoError", path: this.settingsPath, cause: String(cause) });
    }
  }

  saveSettings(settings: EditorSettings): Promise<Result<EditorSettings, AppError>> {
    const checked = v.safeParse(EditorSettingsSchema, settings);
    if (!checked.success) {
      return Promise.resolve(
        err({
          _tag: "ValidationError",
          message: checked.issues.map((i) => i.message).join("; "),
        }),
      );
    }
    const valid = checked.output;
    const run = this.settingsQueue
      .catch(() => undefined)
      .then(async (): Promise<Result<EditorSettings, AppError>> => {
        const writeRes = await writeFileAtomic(
          this.settingsPath,
          `${JSON.stringify(valid, null, 2)}\n`,
          null,
          { mode: 0o600 },
        );
        if (!writeRes.ok) return writeRes;
        return ok(valid);
      });
    this.settingsQueue = run;
    return run;
  }

  async loadHotExitState(): Promise<Result<HotExitState, AppError>> {
    try {
      const raw = await fs.readFile(this.hotExitPath, "utf8");
      const parsed = v.safeParse(HotExitStateSchema, JSON.parse(raw));
      if (!parsed.success) {
        return ok({ schemaVersion: 1, windows: [] });
      }
      return ok(parsed.output);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") {
        return ok({ schemaVersion: 1, windows: [] });
      }
      return err({ _tag: "IoError", path: this.hotExitPath, cause: String(cause) });
    }
  }

  async loadWindowSession(windowKey: string): Promise<Result<HotExitWindow | null, AppError>> {
    const stateRes = await this.loadHotExitState();
    if (!stateRes.ok) return stateRes;
    const found = stateRes.value.windows.find((w) => w.windowKey === windowKey) ?? null;
    return ok(found);
  }

  /** Saving a session also clears its closed flag and makes it the most recent window. */
  saveWindowSession(session: HotExitWindow): Promise<Result<void, AppError>> {
    const checked = v.safeParse(HotExitWindowSchema, session);
    if (!checked.success) {
      return Promise.resolve(
        err({
          _tag: "ValidationError",
          message: checked.issues.map((i) => i.message).join("; "),
        }),
      );
    }
    const valid = checked.output;
    return this.updateHotExit((windows) => [
      ...windows.filter((w) => w.windowKey !== valid.windowKey),
      valid,
    ]);
  }

  /** Keeps the entry (and any unsaved buffers) so reopening that folder restores them. */
  markWindowClosed(windowKey: string): Promise<Result<void, AppError>> {
    return this.updateHotExit((windows) =>
      windows.map((w) => (w.windowKey === windowKey ? { ...w, closed: true } : w)),
    );
  }

  private updateHotExit(
    change: (windows: HotExitWindow[]) => HotExitWindow[],
  ): Promise<Result<void, AppError>> {
    const run = this.hotExitQueue.then(() => this.writeHotExit(change));
    this.hotExitQueue = run;
    return run;
  }

  private async writeHotExit(
    change: (windows: HotExitWindow[]) => HotExitWindow[],
  ): Promise<Result<void, AppError>> {
    const stateRes = await this.loadHotExitState();
    if (!stateRes.ok) return stateRes;

    const next: HotExitState = {
      schemaVersion: 1,
      windows: change([...stateRes.value.windows]),
    };
    const writeRes = await writeFileAtomic(
      this.hotExitPath,
      `${JSON.stringify(next, null, 2)}\n`,
      null,
      { mode: 0o600 },
    );
    if (!writeRes.ok) return writeRes;
    return ok(undefined);
  }
}
