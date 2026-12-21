import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type {
  SshConnectRequest,
  SshHostKeyChallenge,
  SshRemotePlatform,
} from "@inkshine/contracts";
import {
  type AuthenticationType,
  type ClientChannel,
  type ConnectConfig,
  Client as SshClient,
  utils as sshUtils,
} from "ssh2";
import type { DesktopSshStore } from "./desktop-ssh-store.ts";
import { HttpHostClient } from "./http-host-client.ts";
import { parseSshTarget } from "./ssh-config-parser.ts";
import {
  buildLaunchCommandCandidates,
  classifyLaunchFailure,
  parseReadyPort,
} from "./ssh-remote-command.ts";

export interface DesktopSshConnectOutcome {
  readonly client: HttpHostClient | null;
  readonly hostKeyChallenge?: SshHostKeyChallenge;
  readonly passphraseRequired?: boolean;
  readonly remoteHostDisabled?: boolean;
  readonly errorMessage?: string;
  readonly effectiveHost: string;
  readonly effectivePort: number;
  readonly effectiveUsername: string;
}

class HostKeyChallengeAbort extends Error {
  readonly challenge: SshHostKeyChallenge;
  constructor(challenge: SshHostKeyChallenge) {
    super(
      challenge.mismatch
        ? `SSH host key changed for ${challenge.host}:${challenge.port}.`
        : `Verify SSH host key fingerprint for ${challenge.host}:${challenge.port}.`,
    );
    this.challenge = challenge;
  }
}

export class DesktopSshController {
  private readonly store: DesktopSshStore;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;

  constructor(
    store: DesktopSshStore,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
    homeDir: string = os.homedir(),
  ) {
    this.store = store;
    this.env = env;
    this.platform = platform;
    this.homeDir = homeDir;
  }

  async openSshHostClient(options: {
    readonly request: SshConnectRequest;
    readonly onExternalEvent: Parameters<typeof HttpHostClient.prototype.invokeRpc> extends never
      ? never
      : (ev: import("@inkshine/contracts").ExternalFileEvent) => void;
    readonly onConnectionLost: (reason: string) => void;
  }): Promise<DesktopSshConnectOutcome> {
    const req = options.request;
    const defaultUser = os.userInfo().username || "";
    const parsedTarget = parseSshTarget(
      req.host,
      req.username?.trim() || defaultUser,
      req.port ?? 22,
    );
    const effectiveHost = parsedTarget.host.trim();
    const effectivePort = parsedTarget.port;
    const effectiveUsername = req.username?.trim() || parsedTarget.username.trim();

    if (!effectiveHost) {
      return {
        client: null,
        errorMessage: "SSH hostname is required.",
        effectiveHost,
        effectivePort,
        effectiveUsername,
      };
    }
    if (!effectiveUsername) {
      return {
        client: null,
        errorMessage: "SSH username is required.",
        effectiveHost,
        effectivePort,
        effectiveUsername,
      };
    }

    let privateKeyBytes: Buffer | undefined;
    if (req.keyId) {
      const keyMeta = this.store.findKey(req.keyId);
      const loaded = this.store.readPrivateKeyBytes(req.keyId);
      if (!loaded || !keyMeta) {
        return {
          client: null,
          errorMessage: "Selected SSH private key could not be read from disk.",
          effectiveHost,
          effectivePort,
          effectiveUsername,
        };
      }
      if (keyMeta.encrypted && !req.passphrase) {
        return {
          client: null,
          passphraseRequired: true,
          errorMessage: `Passphrase required to unlock SSH key '${keyMeta.name}'.`,
          effectiveHost,
          effectivePort,
          effectiveUsername,
        };
      }
      privateKeyBytes = loaded;
    }

    let jumpClient: SshClient | null = null;
    let targetClient: SshClient | null = null;
    let execChannel: ClientChannel | null = null;
    let forwardServer: net.Server | null = null;
    let closedByUs = false;

    const cleanup = () => {
      try {
        execChannel?.end();
        execChannel?.close();
      } catch {
        // Ignore cleanup errors
      }
      if (forwardServer) {
        try {
          forwardServer.close();
        } catch {
          // Ignore
        }
        forwardServer = null;
      }
      try {
        targetClient?.end();
      } catch {
        // Ignore
      }
      try {
        jumpClient?.end();
      } catch {
        // Ignore
      }
    };

    try {
      let tunnelSock: NodeJS.ReadableStream | undefined;
      const proxyRaw = req.proxyJump?.trim();
      if (proxyRaw && proxyRaw.toLowerCase() !== "none") {
        const parsedJump = parseSshTarget(proxyRaw, effectiveUsername, 22);
        const jumpRes = await this.connectSshSession({
          connectHost: parsedJump.host,
          connectPort: parsedJump.port,
          logicalHost: parsedJump.host,
          logicalPort: parsedJump.port,
          username: parsedJump.username || effectiveUsername,
          privateKeyBytes,
          passphrase: req.passphrase,
          password: req.password,
          trustFingerprint: req.trustFingerprint,
        });
        if (!jumpRes.client) {
          cleanup();
          return {
            client: null,
            ...(jumpRes.challenge ? { hostKeyChallenge: jumpRes.challenge } : {}),
            ...(jumpRes.passphraseRequired ? { passphraseRequired: true } : {}),
            errorMessage: jumpRes.errorMessage
              ? `ProxyJump (${parsedJump.host}) failed: ${jumpRes.errorMessage}`
              : undefined,
            effectiveHost,
            effectivePort,
            effectiveUsername,
          };
        }
        const connectedJumpClient = jumpRes.client;
        jumpClient = connectedJumpClient;
        tunnelSock = await new Promise<ClientChannel>((resolve, reject) => {
          connectedJumpClient.forwardOut(
            "127.0.0.1",
            0,
            effectiveHost,
            effectivePort,
            (err, ch) => {
              if (err) reject(err);
              else resolve(ch);
            },
          );
        });
      }

      const targetRes = await this.connectSshSession({
        connectHost: effectiveHost,
        connectPort: effectivePort,
        logicalHost: effectiveHost,
        logicalPort: effectivePort,
        username: effectiveUsername,
        privateKeyBytes,
        passphrase: req.passphrase,
        password: req.password,
        trustFingerprint: req.trustFingerprint,
        sock: tunnelSock,
      });

      if (!targetRes.client) {
        cleanup();
        return {
          client: null,
          ...(targetRes.challenge ? { hostKeyChallenge: targetRes.challenge } : {}),
          ...(targetRes.passphraseRequired ? { passphraseRequired: true } : {}),
          errorMessage: targetRes.errorMessage,
          effectiveHost,
          effectivePort,
          effectiveUsername,
        };
      }
      targetClient = targetRes.client;

      targetClient.on("close", () => {
        if (!closedByUs) {
          options.onConnectionLost("SSH connection closed");
        }
      });

      const token = crypto.randomBytes(32).toString("hex");
      const platformChoice: SshRemotePlatform = req.remotePlatform ?? "auto";
      const commands = buildLaunchCommandCandidates(platformChoice, req.workspace);

      let readyPort: number | null = null;
      let lastErrMsg = "Failed to start inkshine-host over SSH.";

      for (const cmd of commands) {
        const launchRes = await this.tryLaunchRemoteHost(targetClient, cmd, token);
        if (launchRes.kind === "ready") {
          readyPort = launchRes.remotePort;
          execChannel = launchRes.channel;
          break;
        }
        if (launchRes.kind === "opt-in-disabled") {
          cleanup();
          return {
            client: null,
            remoteHostDisabled: true,
            errorMessage: `Remote host access is disabled on ${effectiveHost}. Enable it in Inkshine Desktop (Command Palette -> Remote Host: Enable SSH Access) or run \`inkshine-host --enable-remote\`.`,
            effectiveHost,
            effectivePort,
            effectiveUsername,
          };
        }
        if (launchRes.kind === "not-found") {
          lastErrMsg = `Could not find inkshine-host on ${effectiveHost}. Ensure Inkshine Desktop is installed and Remote Host is enabled, or install @inkshine/host-server.`;
          continue;
        }
        cleanup();
        return {
          client: null,
          errorMessage: `Remote inkshine-host failed: ${launchRes.message}`,
          effectiveHost,
          effectivePort,
          effectiveUsername,
        };
      }

      if (!readyPort || !execChannel) {
        cleanup();
        return {
          client: null,
          errorMessage: lastErrMsg,
          effectiveHost,
          effectivePort,
          effectiveUsername,
        };
      }

      execChannel.once("close", () => {
        if (!closedByUs) {
          options.onConnectionLost("Remote inkshine-host exited");
        }
      });

      const localForward = await this.startLocalForwardServer(targetClient, readyPort);
      forwardServer = localForward.server;

      const httpClient = new HttpHostClient({
        url: `http://127.0.0.1:${localForward.localPort}`,
        token,
        onExternalEvent: options.onExternalEvent,
        onConnectionLost: (reason) => {
          if (!closedByUs) options.onConnectionLost(reason);
        },
        onClose: () => {
          closedByUs = true;
          cleanup();
        },
      });

      const probe = await httpClient.invokeRpc<Record<string, unknown> | null>(
        "context.getInitial",
        {},
      );
      if (
        !probe ||
        typeof probe !== "object" ||
        ((probe as { ok?: boolean }).ok === false && "error" in probe)
      ) {
        httpClient.close();
        return {
          client: null,
          errorMessage: "SSH tunnel established, but Inkshine HTTP host did not respond.",
          effectiveHost,
          effectivePort,
          effectiveUsername,
        };
      }

      const requestedWorkspace = req.workspace?.trim();
      if (requestedWorkspace && !httpClient.getWorkspaceRoot()) {
        await httpClient.invokeRpc("workspaces.open", { folderPath: requestedWorkspace });
      }

      httpClient.startEventStream();
      return {
        client: httpClient,
        effectiveHost,
        effectivePort,
        effectiveUsername,
      };
    } catch (err) {
      cleanup();
      return {
        client: null,
        errorMessage: err instanceof Error ? err.message : String(err),
        effectiveHost,
        effectivePort,
        effectiveUsername,
      };
    }
  }

  private resolveAgentPath(): string | undefined {
    if (this.env.SSH_AUTH_SOCK?.trim()) {
      return this.env.SSH_AUTH_SOCK.trim();
    }
    const isTestIsolated = Boolean(this.env.INKSHINE_CONFIG_DIR || this.env.INKSHINE_DATA_DIR);
    if (!isTestIsolated && this.platform === "win32") {
      return "\\\\.\\pipe\\openssh-ssh-agent";
    }
    return undefined;
  }

  private resolveFallbackDefaultKey(): Buffer | undefined {
    const isTestIsolated = Boolean(this.env.INKSHINE_CONFIG_DIR || this.env.INKSHINE_DATA_DIR);
    if (isTestIsolated) return undefined;
    for (const candidate of ["id_ed25519", "id_rsa", "id_ecdsa"]) {
      const abs = path.join(this.homeDir, ".ssh", candidate);
      try {
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          return fs.readFileSync(abs);
        }
      } catch {
        // Ignore unreadable default key
      }
    }
    return undefined;
  }

  private connectSshSession(opts: {
    readonly connectHost: string;
    readonly connectPort: number;
    readonly logicalHost: string;
    readonly logicalPort: number;
    readonly username: string;
    readonly privateKeyBytes?: Buffer;
    readonly passphrase?: string;
    readonly password?: string;
    readonly trustFingerprint?: string;
    readonly sock?: NodeJS.ReadableStream;
  }): Promise<{
    readonly client: SshClient | null;
    readonly challenge?: SshHostKeyChallenge;
    readonly passphraseRequired?: boolean;
    readonly errorMessage?: string;
  }> {
    return new Promise((resolve) => {
      const client = new SshClient();
      let settled = false;
      let pendingChallenge: SshHostKeyChallenge | undefined;
      let trustRecorded = false;

      const finish = (res: {
        readonly client: SshClient | null;
        readonly challenge?: SshHostKeyChallenge;
        readonly passphraseRequired?: boolean;
        readonly errorMessage?: string;
      }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const rawKeyBuf = opts.privateKeyBytes ?? this.resolveFallbackDefaultKey();
      const agentPath = opts.privateKeyBytes ? undefined : this.resolveAgentPath();
      let keyBuf: Buffer | undefined = rawKeyBuf;
      if (rawKeyBuf && !opts.privateKeyBytes) {
        const parsed = sshUtils.parseKey(rawKeyBuf, opts.passphrase);
        if (parsed instanceof Error && (agentPath || opts.password)) {
          keyBuf = undefined;
        }
      }

      const authOrder: AuthenticationType[] = [
        ...(opts.privateKeyBytes ? (["publickey"] as const) : []),
        ...(agentPath ? (["agent"] as const) : []),
        ...(!opts.privateKeyBytes && keyBuf ? (["publickey"] as const) : []),
        ...(opts.password ? (["password", "keyboard-interactive"] as const) : []),
      ];
      const authHandler: AuthenticationType[] = authOrder.length > 0 ? authOrder : ["none"];

      client.on("keyboard-interactive", (_name, _instr, _lang, prompts, finishKbd) => {
        if (opts.password && prompts.length === 1 && !prompts[0]?.echo) {
          finishKbd([opts.password]);
        } else {
          finishKbd(prompts.map(() => ""));
        }
      });

      client.once("ready", () => {
        finish({ client });
      });

      client.once("error", (err) => {
        try {
          client.end();
        } catch {
          // Ignore
        }
        if (pendingChallenge) {
          finish({
            client: null,
            challenge: pendingChallenge,
            errorMessage: new HostKeyChallengeAbort(pendingChallenge).message,
          });
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const needPass =
          msg.toLowerCase().includes("passphrase") || msg.toLowerCase().includes("encrypted");
        finish({
          client: null,
          ...(needPass ? { passphraseRequired: true } : {}),
          errorMessage: msg.includes("All configured authentication methods failed")
            ? `SSH authentication failed for ${opts.username}@${opts.logicalHost}.`
            : msg,
        });
      });

      const cfg: ConnectConfig = {
        // @types/ssh2 types `sock` as `Readable`, while `ClientChannel` from ProxyJump is `NodeJS.ReadableStream`.
        ...(opts.sock
          ? { sock: opts.sock as ConnectConfig["sock"] }
          : { host: opts.connectHost, port: opts.connectPort }),
        username: opts.username,
        ...(keyBuf ? { privateKey: keyBuf } : {}),
        ...(keyBuf && opts.passphrase ? { passphrase: opts.passphrase } : {}),
        ...(agentPath ? { agent: agentPath } : {}),
        ...(opts.password ? { password: opts.password, tryKeyboard: true } : {}),
        readyTimeout: 12_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        authHandler,
        hostVerifier: (rawKeyBlob: Buffer) => {
          const checked = this.store.verifyHostKey(opts.logicalHost, opts.logicalPort, rawKeyBlob);
          if (checked.status === "trusted") {
            return true;
          }
          if (checked.status === "mismatch") {
            pendingChallenge = {
              host: opts.logicalHost,
              port: opts.logicalPort,
              keyType: checked.keyType,
              fingerprint: checked.fingerprint,
              mismatch: true,
              expectedFingerprint: checked.expectedFingerprint,
            };
            return false;
          }
          if (opts.trustFingerprint && opts.trustFingerprint.trim() === checked.fingerprint) {
            if (!trustRecorded) {
              trustRecorded = true;
              this.store.trustHostKey(
                opts.logicalHost,
                opts.logicalPort,
                checked.keyType,
                rawKeyBlob,
              );
            }
            return true;
          }
          pendingChallenge = {
            host: opts.logicalHost,
            port: opts.logicalPort,
            keyType: checked.keyType,
            fingerprint: checked.fingerprint,
            mismatch: false,
          };
          return false;
        },
      };

      try {
        client.connect(cfg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const needPass =
          msg.toLowerCase().includes("passphrase") || msg.toLowerCase().includes("encrypted");
        finish({
          client: null,
          ...(needPass ? { passphraseRequired: true } : {}),
          errorMessage: msg,
        });
      }
    });
  }

  private tryLaunchRemoteHost(
    client: SshClient,
    cmd: string,
    token: string,
  ): Promise<
    | { readonly kind: "ready"; readonly remotePort: number; readonly channel: ClientChannel }
    | { readonly kind: "opt-in-disabled" }
    | { readonly kind: "not-found" }
    | { readonly kind: "other"; readonly message: string }
  > {
    return new Promise((resolve) => {
      client.exec(cmd, (err, channel) => {
        if (err || !channel) {
          resolve({ kind: "other", message: err?.message ?? "Failed to open SSH exec channel" });
          return;
        }

        let settled = false;
        let stdoutBuf = "";
        let stderrBuf = "";
        let exitCode: number | null = null;
        let closed = false;

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            channel.close();
          } catch {
            // Ignore
          }
          resolve({ kind: "other", message: "Timed out waiting for remote inkshine-host startup" });
        }, 15_000);

        const maybeClassifyFailure = () => {
          if (settled || !closed) return;
          settled = true;
          clearTimeout(timer);
          const code = exitCode ?? 1;
          const failureKind = classifyLaunchFailure(code, stderrBuf);
          if (failureKind === "opt-in-disabled") {
            resolve({ kind: "opt-in-disabled" });
          } else if (failureKind === "not-found-or-wrong-shell") {
            resolve({ kind: "not-found" });
          } else {
            resolve({ kind: "other", message: stderrBuf.trim() || `remote exit code ${code}` });
          }
        };

        channel.stderr.on("data", (chunk: Buffer) => {
          if (stderrBuf.length < 8192) {
            stderrBuf += chunk.toString("utf8");
          }
        });

        channel.on("data", (chunk: Buffer) => {
          if (settled) return;
          stdoutBuf += chunk.toString("utf8");
          while (true) {
            const nl = stdoutBuf.indexOf("\n");
            if (nl < 0) break;
            const line = stdoutBuf.slice(0, nl);
            stdoutBuf = stdoutBuf.slice(nl + 1);
            const port = parseReadyPort(line);
            if (port !== null) {
              settled = true;
              clearTimeout(timer);
              resolve({ kind: "ready", remotePort: port, channel });
              return;
            }
          }
        });

        channel.on("exit", (code: number | null) => {
          exitCode = code ?? 1;
        });

        channel.once("close", () => {
          closed = true;
          maybeClassifyFailure();
        });

        channel.write(`${token}\n`);
      });
    });
  }

  private startLocalForwardServer(
    client: SshClient,
    remotePort: number,
  ): Promise<{ readonly server: net.Server; readonly localPort: number }> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        client.forwardOut(
          "127.0.0.1",
          socket.remotePort ?? 0,
          "127.0.0.1",
          remotePort,
          (err, ch) => {
            if (err || !ch) {
              socket.destroy();
              return;
            }
            socket.pipe(ch);
            ch.pipe(socket);
            socket.on("error", () => ch.destroy());
            ch.on("error", () => socket.destroy());
          },
        );
      });

      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          server.close();
          reject(new Error("Could not resolve local SSH forward port"));
          return;
        }
        resolve({ server, localPort: addr.port });
      });
    });
  }
}
