import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type AppDirectories,
  CentralSettingsStore,
  resolveAppDirectories,
} from "@inkshine/workspace-fs";
import { type HostServerInstance, createInkshineHostServer } from "./server.ts";

export const REMOTE_HOST_DISABLED_EXIT_CODE = 78;
export const REMOTE_HOST_DISABLED_MARKER = "INKSHINE_REMOTE_HOST_DISABLED";
const MAX_STDIN_TOKEN_BYTES = 4096;

export interface HostCliArgs {
  host?: string;
  port?: number;
  token?: string;
  tokenFile?: string;
  tokenStdin: boolean;
  exitOnStdinEof: boolean;
  requireOptIn: boolean;
  enableRemote?: boolean;
  allowRoots: string[];
  removeRoots: string[];
  allowAnyFolder?: boolean;
  listRoots: boolean;
  workspace?: string;
  pidFile?: string;
  printReady: boolean;
}

export interface HostCliIo {
  readonly env?: NodeJS.ProcessEnv;
  readonly dirs?: AppDirectories;
  readonly stdin?: NodeJS.ReadableStream & { readableEnded?: boolean; resume?: () => void };
  readonly stdout?: Pick<NodeJS.WritableStream, "write">;
  readonly stderr?: Pick<NodeJS.WritableStream, "write">;
  readonly registerSignals?: boolean;
  readonly exit?: (code: number) => void;
}

export interface RunningHostCli {
  readonly exitCode: number;
  readonly instance?: HostServerInstance;
  readonly stop?: () => Promise<void>;
  readonly finished?: Promise<number>;
}

export function parseHostCliArgs(argv: readonly string[]): HostCliArgs {
  const args: HostCliArgs = {
    tokenStdin: false,
    exitOnStdinEof: false,
    requireOptIn: false,
    allowRoots: [],
    removeRoots: [],
    listRoots: false,
    printReady: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    switch (flag) {
      case "--host":
        if (next) {
          args.host = next;
          i += 1;
        }
        break;
      case "--port":
        if (next) {
          const parsed = Number.parseInt(next, 10);
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535) {
            args.port = parsed;
          }
          i += 1;
        }
        break;
      case "--token":
        if (next) {
          args.token = next;
          i += 1;
        }
        break;
      case "--token-file":
        if (next) {
          args.tokenFile = next;
          i += 1;
        }
        break;
      case "--token-stdin":
        args.tokenStdin = true;
        break;
      case "--exit-on-stdin-eof":
        args.exitOnStdinEof = true;
        break;
      case "--require-opt-in":
        args.requireOptIn = true;
        break;
      case "--enable-remote":
        args.enableRemote = true;
        break;
      case "--disable-remote":
        args.enableRemote = false;
        break;
      case "--allow-root":
        if (next) {
          args.allowRoots.push(next);
          i += 1;
        }
        break;
      case "--remove-root":
        if (next) {
          args.removeRoots.push(next);
          i += 1;
        }
        break;
      case "--allow-any-folder":
        args.allowAnyFolder = true;
        break;
      case "--restrict-folders":
        args.allowAnyFolder = false;
        break;
      case "--list-roots":
        args.listRoots = true;
        break;
      case "--workspace":
        if (next) {
          args.workspace = next;
          i += 1;
        }
        break;
      case "--pid-file":
        if (next) {
          args.pidFile = next;
          i += 1;
        }
        break;
      case "--print-ready":
        args.printReady = true;
        break;
      default:
        break;
    }
  }
  return args;
}

function expandHomeShortcut(rawPath: string | null): string | null {
  if (!rawPath) return null;
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

interface StdinController {
  readTokenLine(timeoutMs?: number): Promise<string | undefined>;
  onEof(listener: () => void): () => void;
  dispose(): void;
}

function createStdinController(
  stdin: NodeJS.ReadableStream & { readableEnded?: boolean; resume?: () => void },
): StdinController {
  let buffered = "";
  let lineResolved = false;
  let firstLine: string | undefined;
  let ended = Boolean(stdin.readableEnded);
  let waitLineResolve: ((line: string | undefined) => void) | null = null;
  let waitLineReject: ((err: Error) => void) | null = null;
  const eofListeners = new Set<() => void>();

  const finishLine = (line: string | undefined) => {
    if (lineResolved) return;
    lineResolved = true;
    firstLine = line;
    const resolve = waitLineResolve;
    waitLineResolve = null;
    waitLineReject = null;
    resolve?.(line);
  };

  const failLine = (error: Error) => {
    if (lineResolved) return;
    lineResolved = true;
    const reject = waitLineReject;
    waitLineResolve = null;
    waitLineReject = null;
    reject?.(error);
  };

  const triggerEof = () => {
    if (ended) return;
    ended = true;
    if (!lineResolved) {
      const trimmed = buffered.replace(/\r$/, "").trim();
      finishLine(trimmed.length > 0 ? trimmed : undefined);
    }
    for (const listener of [...eofListeners]) {
      listener();
    }
  };

  const onData = (chunk: Buffer | string) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (!lineResolved) {
      buffered += text;
      if (Buffer.byteLength(buffered, "utf8") > MAX_STDIN_TOKEN_BYTES) {
        const nlIdx = buffered.indexOf("\n");
        if (nlIdx < 0 || nlIdx > MAX_STDIN_TOKEN_BYTES) {
          failLine(new Error("Stdin token line exceeds 4096 bytes"));
          return;
        }
      }
      const nl = buffered.indexOf("\n");
      if (nl >= 0) {
        const line = buffered.slice(0, nl).replace(/\r$/, "").trim();
        buffered = "";
        finishLine(line.length > 0 ? line : undefined);
      }
    }
  };

  const onEnd = () => triggerEof();
  const onClose = () => triggerEof();

  stdin.on("data", onData);
  stdin.on("end", onEnd);
  stdin.on("close", onClose);
  stdin.resume?.();

  return {
    readTokenLine(timeoutMs = 10_000): Promise<string | undefined> {
      if (lineResolved) return Promise.resolve(firstLine);
      if (ended) {
        const trimmed = buffered.replace(/\r$/, "").trim();
        finishLine(trimmed.length > 0 ? trimmed : undefined);
        return Promise.resolve(firstLine);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waitLineResolve = null;
          waitLineReject = null;
          reject(new Error("Timed out waiting for token on stdin"));
        }, timeoutMs);
        waitLineResolve = (val) => {
          clearTimeout(timer);
          resolve(val);
        };
        waitLineReject = (err) => {
          clearTimeout(timer);
          reject(err);
        };
      });
    },
    onEof(listener) {
      if (ended) {
        queueMicrotask(listener);
        return () => undefined;
      }
      eofListeners.add(listener);
      return () => eofListeners.delete(listener);
    },
    dispose() {
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      stdin.off("close", onClose);
      eofListeners.clear();
    },
  };
}

function normalizeRootCliPath(rawPath: string): string {
  const expanded = expandHomeShortcut(rawPath.trim()) ?? rawPath.trim();
  const abs = path.resolve(expanded);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

export async function updateRemoteHostPolicy(
  dirs: AppDirectories,
  changes: {
    readonly enableRemote?: boolean;
    readonly allowRoots?: readonly string[];
    readonly removeRoots?: readonly string[];
    readonly allowAnyFolder?: boolean;
  },
): Promise<{
  readonly settingsPath: string;
  readonly remoteHostEnabled: boolean;
  readonly remoteAllowAnyFolder: boolean;
  readonly remoteAllowedRoots: readonly string[];
}> {
  const store = new CentralSettingsStore(dirs);
  const loaded = await store.loadSettings();
  if (!loaded.ok) {
    throw new Error(`Failed to load settings: ${loaded.error._tag}`);
  }
  const current = loaded.value;
  let roots = [...(current.remoteAllowedRoots ?? [])];

  if (changes.removeRoots && changes.removeRoots.length > 0) {
    const toRemove = new Set(changes.removeRoots.map(normalizeRootCliPath));
    roots = roots.filter(
      (r) => !toRemove.has(normalizeRootCliPath(r)) && !toRemove.has(path.resolve(r)),
    );
  }
  if (changes.allowRoots && changes.allowRoots.length > 0) {
    for (const raw of changes.allowRoots) {
      const normalized = normalizeRootCliPath(raw);
      if (!roots.includes(normalized)) {
        roots.push(normalized);
      }
    }
  }

  const saved = await store.saveSettings({
    ...current,
    remoteHostEnabled: changes.enableRemote ?? current.remoteHostEnabled,
    remoteAllowAnyFolder: changes.allowAnyFolder ?? current.remoteAllowAnyFolder,
    remoteAllowedRoots: roots,
  });
  if (!saved.ok) {
    throw new Error(`Failed to save settings: ${saved.error._tag}`);
  }
  return {
    settingsPath: path.join(dirs.config, "settings.json"),
    remoteHostEnabled: Boolean(saved.value.remoteHostEnabled),
    remoteAllowAnyFolder: Boolean(saved.value.remoteAllowAnyFolder),
    remoteAllowedRoots: saved.value.remoteAllowedRoots ?? [],
  };
}

export async function setRemoteHostEnabled(
  dirs: AppDirectories,
  enabled: boolean,
): Promise<{ readonly settingsPath: string; readonly enabled: boolean }> {
  const updated = await updateRemoteHostPolicy(dirs, { enableRemote: enabled });
  return {
    settingsPath: updated.settingsPath,
    enabled: updated.remoteHostEnabled,
  };
}

export async function isRemoteHostOptedIn(dirs: AppDirectories): Promise<boolean> {
  const store = new CentralSettingsStore(dirs);
  const loaded = await store.loadSettings();
  return loaded.ok && loaded.value.remoteHostEnabled === true;
}

export async function runHostServerCli(
  argv: readonly string[],
  io: HostCliIo = {},
): Promise<RunningHostCli> {
  const env = io.env ?? process.env;
  const dirs = io.dirs ?? resolveAppDirectories(env);
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const registerSignals = io.registerSignals ?? true;
  const cli = parseHostCliArgs(argv);

  const hasPolicyMutation =
    cli.enableRemote !== undefined ||
    cli.allowRoots.length > 0 ||
    cli.removeRoots.length > 0 ||
    cli.allowAnyFolder !== undefined;
  const wantsServerStart =
    cli.requireOptIn ||
    cli.printReady ||
    cli.tokenStdin ||
    cli.exitOnStdinEof ||
    cli.host !== undefined ||
    cli.port !== undefined ||
    cli.token !== undefined ||
    cli.tokenFile !== undefined ||
    cli.workspace !== undefined ||
    cli.pidFile !== undefined;

  if (!cli.requireOptIn && hasPolicyMutation) {
    const updated = await updateRemoteHostPolicy(dirs, {
      enableRemote: cli.enableRemote,
      allowRoots: cli.allowRoots,
      removeRoots: cli.removeRoots,
      allowAnyFolder: cli.allowAnyFolder,
    });
    if (!wantsServerStart && !cli.listRoots) {
      stdout.write(
        `Remote host access ${updated.remoteHostEnabled ? "enabled" : "disabled"} in ${updated.settingsPath} (allowedRoots=${updated.remoteAllowedRoots.length}, allowAnyFolder=${updated.remoteAllowAnyFolder})\n`,
      );
      return { exitCode: 0 };
    }
  }

  if (cli.listRoots) {
    const store = new CentralSettingsStore(dirs);
    const loaded = await store.loadSettings();
    const s = loaded.ok ? loaded.value : null;
    stdout.write(
      `${JSON.stringify({
        remoteHostEnabled: Boolean(s?.remoteHostEnabled),
        remoteAllowAnyFolder: Boolean(s?.remoteAllowAnyFolder),
        remoteAllowedRoots: s?.remoteAllowedRoots ?? [],
      })}\n`,
    );
    return { exitCode: 0 };
  }

  let allowedRoots: readonly string[] | null = null;
  if (cli.requireOptIn) {
    const store = new CentralSettingsStore(dirs);
    const loaded = await store.loadSettings();
    if (!loaded.ok || loaded.value.remoteHostEnabled !== true) {
      stderr.write(
        `${REMOTE_HOST_DISABLED_MARKER}: Remote host access is disabled in Inkshine settings. Enable it in Inkshine Desktop (Command Palette -> "Remote Host: Enable SSH Access") or run "inkshine-host --enable-remote".\n`,
      );
      return { exitCode: REMOTE_HOST_DISABLED_EXIT_CODE };
    }
    allowedRoots = loaded.value.remoteAllowAnyFolder
      ? null
      : (loaded.value.remoteAllowedRoots ?? []);
  }

  const stdinController =
    cli.tokenStdin || cli.exitOnStdinEof ? createStdinController(stdin) : null;

  const envPortRaw = env.INKSHINE_PORT;
  const envPort = envPortRaw ? Number.parseInt(envPortRaw, 10) : undefined;

  let providedToken = cli.token ?? env.INKSHINE_TOKEN;
  if (!providedToken && cli.tokenFile && fs.existsSync(cli.tokenFile)) {
    providedToken = fs.readFileSync(cli.tokenFile, "utf8").trim();
  }
  if (!providedToken && cli.tokenStdin && stdinController) {
    providedToken = await stdinController.readTokenLine();
  }

  const host = cli.host ?? env.INKSHINE_HOST ?? "127.0.0.1";
  const port = cli.port ?? (envPort !== undefined && Number.isFinite(envPort) ? envPort : 48731);
  const workspace = expandHomeShortcut(cli.workspace ?? env.INKSHINE_WORKSPACE ?? null);

  const instance = createInkshineHostServer({
    host,
    port,
    token: providedToken,
    dirs,
    initialWorkspaceRoot: workspace,
    allowedRoots,
  });

  const info = await instance.start();

  if (cli.tokenFile && !fs.existsSync(cli.tokenFile)) {
    fs.mkdirSync(path.dirname(path.resolve(cli.tokenFile)), { recursive: true });
    fs.writeFileSync(cli.tokenFile, `${info.token}\n`, { mode: 0o600 });
  }
  if (cli.pidFile) {
    fs.mkdirSync(path.dirname(path.resolve(cli.pidFile)), { recursive: true });
    fs.writeFileSync(cli.pidFile, `${process.pid}\n`, "utf8");
  }

  if (cli.printReady) {
    const readyPayload: Record<string, unknown> = {
      url: info.url,
      port: info.port,
      pid: process.pid,
    };
    if (!providedToken) {
      readyPayload.token = info.token;
    }
    stdout.write(`${JSON.stringify(readyPayload)}\n`);
  } else {
    stdout.write(`Inkshine host server listening on ${info.url}\n`);
    if (!providedToken) {
      stdout.write(`Bearer token: ${info.token}\n`);
    }
  }

  let shuttingDown = false;
  let resolveFinished!: (code: number) => void;
  const finished = new Promise<number>((resolve) => {
    resolveFinished = resolve;
  });

  let removeSigint: (() => void) | undefined;
  let removeSigterm: (() => void) | undefined;
  let removeEof: (() => void) | undefined;

  const stop = async (): Promise<void> => {
    if (shuttingDown) {
      await finished;
      return;
    }
    shuttingDown = true;
    removeEof?.();
    removeSigint?.();
    removeSigterm?.();
    stdinController?.dispose();
    await instance.stop();
    if (cli.pidFile) {
      fs.rmSync(cli.pidFile, { force: true });
    }
    resolveFinished(0);
    io.exit?.(0);
  };

  if (cli.exitOnStdinEof && stdinController) {
    removeEof = stdinController.onEof(() => {
      void stop();
    });
  }

  if (registerSignals) {
    const onSigint = () => void stop();
    const onSigterm = () => void stop();
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    removeSigint = () => process.off("SIGINT", onSigint);
    removeSigterm = () => process.off("SIGTERM", onSigterm);
  }

  return { exitCode: 0, instance, stop, finished };
}
