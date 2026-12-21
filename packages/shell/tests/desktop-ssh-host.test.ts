import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { AppError, DirectoryEntry, Result } from "@inkshine/contracts";
import { Server as SshServer, utils as sshUtils } from "ssh2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  REMOTE_HOST_DISABLED_EXIT_CODE,
  REMOTE_HOST_DISABLED_MARKER,
  createInkshineHostServer,
} from "../../host-server/src/index.ts";
import { DesktopSshController } from "../src/desktop-ssh-controller.ts";
import {
  DesktopSshStore,
  resolveSshConnectWorkspace,
  sha256Fingerprint,
} from "../src/desktop-ssh-store.ts";
import { parseSshConfig, parseSshTarget } from "../src/ssh-config-parser.ts";
import {
  HOST_NOT_FOUND_MARKER,
  buildLaunchCommandCandidates,
  classifyLaunchFailure,
  parseReadyPort,
} from "../src/ssh-remote-command.ts";

function generateValidEd25519Pair() {
  // Work around an upstream ssh2.utils.generateKeyPairSync("ed25519") bug that
  // drops a leading zero byte in ~1/128 random keys and fails parseKey.
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const pair = sshUtils.generateKeyPairSync("ed25519");
    const priv = sshUtils.parseKey(pair.private);
    const pub = sshUtils.parseKey(pair.public);
    if (
      !(priv instanceof Error) &&
      !Array.isArray(priv) &&
      !(pub instanceof Error) &&
      !Array.isArray(pub)
    ) {
      return { pair, parsedPub: pub };
    }
  }
  throw new Error("Could not generate valid ed25519 test key pair");
}

function buildHashedKnownHostToken(hostToken: string, salt = crypto.randomBytes(20)): string {
  const hmac = crypto.createHmac("sha1", salt).update(hostToken, "utf8").digest("base64");
  return `|1|${salt.toString("base64")}|${hmac}`;
}

describe("desktop-ssh-host", () => {
  let tmpBase = "";
  let dirs: { config: string; data: string; cache: string };

  beforeEach(async () => {
    tmpBase = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-desktop-ssh-test-")),
    );
    dirs = {
      config: path.join(tmpBase, "xdg-config"),
      data: path.join(tmpBase, "xdg-data"),
      cache: path.join(tmpBase, "xdg-cache"),
    };
  });

  afterEach(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it("parses ssh targets and ~/.ssh/config entries across platforms", () => {
    expect(parseSshTarget("alice@devbox.internal:2222")).toEqual({
      host: "devbox.internal",
      port: 2222,
      username: "alice",
    });
    expect(parseSshTarget("ssh://bob@[fd00::1]:2022/")).toEqual({
      host: "fd00::1",
      port: 2022,
      username: "bob",
    });

    const entries = parseSshConfig(`
# Global defaults should be skipped as Host entry
Host *
  ServerAliveInterval 60

Host win-ws "mac studio"
  HostName=10.20.30.40
  User = carol
  Port 2200
  IdentityFile "~/.ssh/id_ed25519"
  ProxyJump bastion.internal:2222
`);

    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      name: "win-ws",
      hostName: "10.20.30.40",
      user: "carol",
      port: 2200,
      identityFile: "~/.ssh/id_ed25519",
      proxyJump: "bastion.internal:2222",
    });
    expect(entries[1]?.name).toBe("mac studio");
  });

  it("builds POSIX, Windows cmd, and Windows PowerShell launch commands cleanly", () => {
    const posix = buildLaunchCommandCandidates("posix", "/srv/notes dir's");
    expect(posix).toHaveLength(1);
    expect(posix[0]).toContain("--token-stdin --exit-on-stdin-eof --require-opt-in --print-ready");
    expect(posix[0]).toContain("--workspace '/srv/notes dir'\\''s'");

    const win = buildLaunchCommandCandidates("windows", "C:\\Users\\Alice\\Notes");
    expect(win).toHaveLength(2);
    expect(win[0]).toContain("%USERPROFILE%\\.local\\bin\\inkshine-host.cmd");
    expect(win[0]).toContain('--workspace "C:\\Users\\Alice\\Notes"');
    expect(win[1]).toContain("Join-Path $env:USERPROFILE");
    expect(win[1]).toContain("'C:\\Users\\Alice\\Notes'");

    const auto = buildLaunchCommandCandidates("auto");
    expect(auto).toHaveLength(3);

    expect(parseReadyPort('{"port": 43123}')).toBe(43123);
    expect(classifyLaunchFailure(REMOTE_HOST_DISABLED_EXIT_CODE, REMOTE_HOST_DISABLED_MARKER)).toBe(
      "opt-in-disabled",
    );
    expect(classifyLaunchFailure(127, HOST_NOT_FOUND_MARKER)).toBe("not-found-or-wrong-shell");
  });

  it("imports keys & ssh config, verifies plain and hashed known_hosts, and forgets entries", async () => {
    const fakeHome = path.join(tmpBase, "home");
    const sshDir = path.join(fakeHome, ".ssh");
    await fs.mkdir(sshDir, { recursive: true });

    const { pair: clientKeys } = generateValidEd25519Pair();
    const privPath = path.join(sshDir, "id_work_ed25519");
    await fs.writeFile(privPath, clientKeys.private, { encoding: "utf8", mode: 0o600 });

    const cfgPath = path.join(sshDir, "config");
    await fs.writeFile(
      cfgPath,
      `
Host prod-notes
  HostName 192.168.10.50
  User dave
  Port 2222
  IdentityFile ~/.ssh/id_work_ed25519
`,
      "utf8",
    );

    const store = new DesktopSshStore(
      dirs,
      { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
      fakeHome,
    );

    const profiles = store.importSshConfigFile(cfgPath, fakeHome);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.host).toBe("192.168.10.50");
    expect(profiles[0]?.keyId).toBeTruthy();
    const keys = store.listKeys();
    expect(keys).toHaveLength(1);
    const firstKey = keys[0];
    expect(firstKey?.origin).toBe("imported");
    if (firstKey) {
      expect(store.findKey(firstKey.id)?.origin).toBe("imported");
    }

    const { parsedPub: parsedHostA } = generateValidEd25519Pair();
    const blobA = parsedHostA.getPublicSSH();

    expect(store.verifyHostKey("192.168.10.50", 2222, blobA).status).toBe("untrusted");
    store.trustHostKey("192.168.10.50", 2222, parsedHostA.type, blobA);
    expect(store.verifyHostKey("192.168.10.50", 2222, blobA).status).toBe("trusted");

    const { parsedPub: parsedHostB } = generateValidEd25519Pair();
    const mismatchRes = store.verifyHostKey("192.168.10.50", 2222, parsedHostB.getPublicSSH());
    expect(mismatchRes.status).toBe("mismatch");

    // Different key algorithm for an already-known host must still report mismatch (never untrusted)
    const { parsedPub: parsedRsa } = (() => {
      const rsaPair = sshUtils.generateKeyPairSync("rsa", { bits: 2048 });
      const pub = sshUtils.parseKey(rsaPair.public);
      if (pub instanceof Error || Array.isArray(pub)) throw new Error("RSA test key parse failed");
      return { parsedPub: pub };
    })();
    expect(store.verifyHostKey("192.168.10.50", 2222, parsedRsa.getPublicSSH()).status).toBe(
      "mismatch",
    );

    expect(store.forgetKnownHost("192.168.10.50", 2222)).toBe(true);
    expect(store.verifyHostKey("192.168.10.50", 2222, blobA).status).toBe("untrusted");

    // @revoked marker in known_hosts rejects the key even if trusted elsewhere
    await fs.writeFile(
      path.join(sshDir, "known_hosts"),
      `@revoked [192.168.10.50]:2222 ${parsedHostA.type} ${blobA.toString("base64")}\n`,
      "utf8",
    );
    const revokedStore = new DesktopSshStore(dirs, {}, fakeHome);
    revokedStore.trustHostKey("192.168.10.50", 2222, parsedHostA.type, blobA);
    const revokedCheck = revokedStore.verifyHostKey("192.168.10.50", 2222, blobA);
    expect(revokedCheck.status).toBe("mismatch");
    if (revokedCheck.status === "mismatch") {
      expect(revokedCheck.expectedFingerprint).toBe("REVOKED");
    }

    // Also verify hashed |1|... known_hosts matching when not isolated
    const hashedToken = buildHashedKnownHostToken("hashed.example.internal");
    await fs.writeFile(
      path.join(sshDir, "known_hosts"),
      `${hashedToken} ${parsedHostA.type} ${blobA.toString("base64")}\n`,
      "utf8",
    );
    const liveUserStore = new DesktopSshStore(dirs, {}, fakeHome);
    expect(liveUserStore.verifyHostKey("hashed.example.internal", 22, blobA).status).toBe(
      "trusted",
    );
  });

  it("completes TOFU, SSH auth, loopback host tunnel, allowedRoots enforcement, and mismatch rejection", async () => {
    const allowedDir = path.join(tmpBase, "allowed-workspace");
    const outsideDir = path.join(tmpBase, "outside-secret");
    await fs.mkdir(allowedDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(allowedDir, "ssh-note.md"), "# SSH\r\nLine 2\r\n", "utf8");
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await fs.writeFile(path.join(allowedDir, "dot.png"), Buffer.from(pngBase64, "base64"));
    await fs.writeFile(path.join(outsideDir, "secret.md"), "no access", "utf8");

    const fakeHome = path.join(tmpBase, "home");
    await fs.mkdir(fakeHome, { recursive: true });

    const { pair: clientPair, parsedPub: parsedClientPub } = generateValidEd25519Pair();
    const clientPrivPath = path.join(tmpBase, "client_ed25519");
    await fs.writeFile(clientPrivPath, clientPair.private, { encoding: "utf8", mode: 0o600 });

    const { pair: hostPair1, parsedPub: parsedHost1 } = generateValidEd25519Pair();
    const hostFp1 = sha256Fingerprint(parsedHost1.getPublicSSH());

    const activeHostServers: Array<Awaited<ReturnType<typeof createInkshineHostServer>> | null> =
      [];
    let optInDisabledMode = false;
    let execStdinEnded = false;

    const sshServer = new SshServer({ hostKeys: [hostPair1.private] }, (conn) => {
      conn.on("error", () => {});
      conn.on("authentication", (ctx) => {
        if (ctx.method === "publickey") {
          const clientPubBlob = parsedClientPub.getPublicSSH();
          if (ctx.key.data.length !== clientPubBlob.length || !ctx.key.data.equals(clientPubBlob)) {
            ctx.reject(["publickey"]);
            return;
          }
          if (!ctx.signature) {
            ctx.accept();
            return;
          }
          if (ctx.blob && parsedClientPub.verify(ctx.blob, ctx.signature, ctx.key.algo)) {
            ctx.accept();
            return;
          }
        }
        ctx.reject(["publickey"]);
      });

      conn.on("ready", () => {
        conn.on("session", (accept) => {
          const session = accept();
          session.on("exec", (acceptExec) => {
            const stream = acceptExec();
            if (optInDisabledMode) {
              stream.stderr.write(`${REMOTE_HOST_DISABLED_MARKER}\n`);
              stream.exit(REMOTE_HOST_DISABLED_EXIT_CODE);
              stream.close();
              return;
            }

            let tokenBuf = "";
            let started = false;
            let hostInstance: ReturnType<typeof createInkshineHostServer> | null = null;

            stream.on("data", (chunk: Buffer) => {
              if (started) return;
              tokenBuf += chunk.toString("utf8");
              const nl = tokenBuf.indexOf("\n");
              if (nl < 0) return;
              started = true;
              const token = tokenBuf.slice(0, nl).trim();

              hostInstance = createInkshineHostServer({
                host: "127.0.0.1",
                port: 0,
                token,
                initialWorkspaceRoot: allowedDir,
                allowedRoots: [allowedDir],
                dirs: {
                  config: path.join(tmpBase, "remote-xdg-cfg"),
                  data: path.join(tmpBase, "remote-xdg-data"),
                  cache: path.join(tmpBase, "remote-xdg-cache"),
                },
              });
              activeHostServers.push(hostInstance);
              void hostInstance.start().then((info) => {
                stream.write(`${JSON.stringify({ port: info.port })}\n`);
              });
            });

            stream.on("end", () => {
              execStdinEnded = true;
              void hostInstance?.stop().finally(() => {
                try {
                  stream.exit(0);
                  stream.close();
                } catch {
                  // Ignore already-closed channel
                }
              });
            });
          });
        });

        conn.on("tcpip", (accept, reject, info) => {
          const upstream = net.connect(info.destPort, info.destIP, () => {
            const ch = accept();
            ch.pipe(upstream);
            upstream.pipe(ch);
            ch.on("error", () => upstream.destroy());
            upstream.on("error", () => ch.destroy());
          });
          upstream.on("error", () => reject());
        });
      });
    });

    await new Promise<void>((resolve) => sshServer.listen(0, "127.0.0.1", resolve));
    const sshAddr = sshServer.address();
    if (!sshAddr || typeof sshAddr === "string") {
      throw new Error("Could not bind test SSH server");
    }

    try {
      const store = new DesktopSshStore(
        dirs,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        fakeHome,
      );
      const importedKey = store.importKeyFromPath(clientPrivPath);
      expect(importedKey.origin).toBe("imported");
      const controller = new DesktopSshController(
        store,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        "linux",
        fakeHome,
      );

      // 1) Opt-in disabled host key challenge -> wait: host key challenge comes BEFORE exec, so do TOFU first
      const tofuOutcome = await controller.openSshHostClient({
        request: {
          host: "127.0.0.1",
          port: sshAddr.port,
          username: "tester",
          keyId: importedKey.id,
          remotePlatform: "posix",
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(tofuOutcome.client).toBeNull();
      expect(tofuOutcome.hostKeyChallenge).toEqual({
        host: "127.0.0.1",
        port: sshAddr.port,
        keyType: parsedHost1.type,
        fingerprint: hostFp1,
        mismatch: false,
      });

      // 2) Opt-in disabled after trusting fingerprint
      optInDisabledMode = true;
      const disabledOutcome = await controller.openSshHostClient({
        request: {
          host: "127.0.0.1",
          port: sshAddr.port,
          username: "tester",
          keyId: importedKey.id,
          remotePlatform: "posix",
          trustFingerprint: hostFp1,
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(disabledOutcome.client).toBeNull();
      expect(disabledOutcome.remoteHostDisabled).toBe(true);
      optInDisabledMode = false;

      // 3) Connect with trusted key, inspect allowedRoots virtual listing, open CRLF note, fetch asset, block outside workspace
      const liveOutcome = await controller.openSshHostClient({
        request: {
          host: "127.0.0.1",
          port: sshAddr.port,
          username: "tester",
          keyId: importedKey.id,
          workspace: allowedDir,
          remotePlatform: "posix",
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      if (!liveOutcome.client) {
        throw new Error("Expected SSH connection to succeed");
      }
      const httpClient = liveOutcome.client;

      const rootsRes = await httpClient.invokeRpc<
        Result<{ readonly entries: readonly DirectoryEntry[] }, AppError>
      >("workspace.listSubdirectories", { dirPath: "" });
      expect(rootsRes.ok).toBe(true);
      if (rootsRes.ok) {
        expect(rootsRes.value.entries.map((e) => e.path)).toEqual([await fs.realpath(allowedDir)]);
      }

      const openOutside = await httpClient.invokeRpc<Result<unknown, AppError>>("workspaces.open", {
        folderPath: outsideDir,
      });
      expect(openOutside.ok).toBe(false);

      const noteRes = await httpClient.invokeRpc<Result<{ readonly content: string }, AppError>>(
        "workspace.readFile",
        { filePath: path.join(allowedDir, "ssh-note.md") },
      );
      expect(noteRes.ok).toBe(true);
      if (noteRes.ok) {
        expect(noteRes.value.content).toBe("# SSH\r\nLine 2\r\n");
      }

      const assetRes = await httpClient.fetchAsset(path.join(allowedDir, "ssh-note.md"), "dot.png");
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toContain("image/png");

      httpClient.close();
      await new Promise((r) => setTimeout(r, 150));
      expect(execStdinEnded).toBe(true);
    } finally {
      for (const s of activeHostServers) {
        await s?.stop();
      }
      await new Promise<void>((resolve) => sshServer.close(() => resolve()));
    }

    // 4) Changed host key on same host:port -> mismatch challenge
    const { pair: hostPair2, parsedPub: parsedHost2 } = generateValidEd25519Pair();
    const hostFp2 = sha256Fingerprint(parsedHost2.getPublicSSH());

    const mismatchServer = new SshServer({ hostKeys: [hostPair2.private] }, (conn) => {
      conn.on("error", () => {});
      conn.on("authentication", (ctx) => ctx.reject());
    });
    await new Promise<void>((resolve) => mismatchServer.listen(sshAddr.port, "127.0.0.1", resolve));
    try {
      const store = new DesktopSshStore(
        dirs,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        fakeHome,
      );
      const controller = new DesktopSshController(
        store,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        "linux",
        fakeHome,
      );
      const mismatchOutcome = await controller.openSshHostClient({
        request: {
          host: "127.0.0.1",
          port: sshAddr.port,
          username: "tester",
          remotePlatform: "posix",
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(mismatchOutcome.client).toBeNull();
      expect(mismatchOutcome.hostKeyChallenge).toEqual({
        host: "127.0.0.1",
        port: sshAddr.port,
        keyType: parsedHost2.type,
        fingerprint: hostFp2,
        mismatch: true,
        expectedFingerprint: hostFp1,
      });
    } finally {
      await new Promise<void>((resolve) => mismatchServer.close(() => resolve()));
    }
  });

  it("omits encrypted fallback default key when password auth is provided", async () => {
    const tmpBase = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-ssh-enc-fallback-")),
    );
    const fakeHome = path.join(tmpBase, "home");
    const sshDir = path.join(fakeHome, ".ssh");
    const allowedDir = path.join(tmpBase, "workspace");
    const dirs = {
      config: path.join(tmpBase, "xdg-cfg"),
      data: path.join(tmpBase, "xdg-data"),
      cache: path.join(tmpBase, "xdg-cache"),
    };
    const activeHostServers: Array<ReturnType<typeof createInkshineHostServer>> = [];

    try {
      await fs.mkdir(sshDir, { recursive: true });
      await fs.mkdir(allowedDir, { recursive: true });
      await fs.mkdir(dirs.config, { recursive: true });
      await fs.mkdir(dirs.data, { recursive: true });
      await fs.mkdir(dirs.cache, { recursive: true });

      const { privateKey: encPrivatePem } = crypto.generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: {
          type: "pkcs1",
          format: "pem",
          cipher: "aes-256-cbc",
          passphrase: "key-secret-passphrase",
        },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      await fs.writeFile(path.join(sshDir, "id_ed25519"), encPrivatePem, { mode: 0o600 });

      const { pair: hostPair, parsedPub: parsedHostPub } = generateValidEd25519Pair();
      const hostFingerprint = sha256Fingerprint(parsedHostPub.getPublicSSH());
      const sshServer = new SshServer({ hostKeys: [hostPair.private] }, (conn) => {
        conn.on("error", () => {});
        conn.on("authentication", (ctx) => {
          if (ctx.method === "password" && ctx.username === "tester" && ctx.password === "pw123") {
            ctx.accept();
            return;
          }
          ctx.reject(["password"]);
        });
        conn.on("ready", () => {
          conn.on("session", (accept) => {
            const session = accept();
            session.on("exec", (acceptExec) => {
              const stream = acceptExec();
              let tokenBuf = "";
              let started = false;
              let hostInstance: ReturnType<typeof createInkshineHostServer> | null = null;
              stream.on("data", (chunk: Buffer) => {
                if (started) return;
                tokenBuf += chunk.toString("utf8");
                const nl = tokenBuf.indexOf("\n");
                if (nl < 0) return;
                started = true;
                const token = tokenBuf.slice(0, nl).trim();
                hostInstance = createInkshineHostServer({
                  host: "127.0.0.1",
                  port: 0,
                  token,
                  initialWorkspaceRoot: allowedDir,
                  allowedRoots: [allowedDir],
                  dirs: {
                    config: path.join(tmpBase, "remote-xdg-cfg"),
                    data: path.join(tmpBase, "remote-xdg-data"),
                    cache: path.join(tmpBase, "remote-xdg-cache"),
                  },
                });
                activeHostServers.push(hostInstance);
                void hostInstance.start().then((info) => {
                  stream.write(`${JSON.stringify({ port: info.port })}\n`);
                });
              });
              stream.on("end", () => {
                void hostInstance?.stop().finally(() => {
                  try {
                    stream.exit(0);
                    stream.close();
                  } catch {
                    // Ignore already-closed channel
                  }
                });
              });
            });
          });
          conn.on("tcpip", (accept, reject, info) => {
            const upstream = net.connect(info.destPort, info.destIP, () => {
              const ch = accept();
              ch.pipe(upstream);
              upstream.pipe(ch);
              ch.on("error", () => upstream.destroy());
              upstream.on("error", () => ch.destroy());
            });
            upstream.on("error", () => reject());
          });
        });
      });

      await new Promise<void>((resolve) => sshServer.listen(0, "127.0.0.1", resolve));
      const sshAddr = sshServer.address();
      if (!sshAddr || typeof sshAddr === "string") {
        throw new Error("Could not bind test SSH server");
      }

      try {
        const store = new DesktopSshStore(
          dirs,
          { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
          fakeHome,
        );
        const controller = new DesktopSshController(
          store,
          { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
          "linux",
          fakeHome,
        );
        const outcome = await controller.openSshHostClient({
          request: {
            host: "127.0.0.1",
            port: sshAddr.port,
            username: "tester",
            password: "pw123",
            remotePlatform: "posix",
            trustFingerprint: hostFingerprint,
          },
          onExternalEvent: () => {},
          onConnectionLost: () => {},
        });
        expect(outcome.errorMessage).toBeUndefined();
        expect(outcome.passphraseRequired).toBeUndefined();
        expect(outcome.client).not.toBeNull();
        outcome.client?.close();
      } finally {
        await new Promise<void>((resolve) => sshServer.close(() => resolve()));
      }
    } finally {
      for (const s of activeHostServers) {
        await s.stop();
      }
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it("opens requested workspace via RPC when forced command starts without --workspace and tolerates disallowed paths", async () => {
    const allowedDir = path.join(tmpBase, "allowed-forced");
    const outsideDir = path.join(tmpBase, "outside-forced");
    const fakeHome = path.join(tmpBase, "home-forced");
    await fs.mkdir(allowedDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.mkdir(fakeHome, { recursive: true });

    const { pair: clientPair, parsedPub: parsedClientPub } = generateValidEd25519Pair();
    const clientPrivPath = path.join(tmpBase, "client_forced_ed25519");
    await fs.writeFile(clientPrivPath, clientPair.private, { encoding: "utf8", mode: 0o600 });

    const { pair: hostPair, parsedPub: parsedHostPub } = generateValidEd25519Pair();
    const hostFp = sha256Fingerprint(parsedHostPub.getPublicSSH());
    const activeHostServers: Array<ReturnType<typeof createInkshineHostServer>> = [];

    const sshServer = new SshServer({ hostKeys: [hostPair.private] }, (conn) => {
      conn.on("error", () => {});
      conn.on("authentication", (ctx) => {
        if (ctx.method === "publickey") {
          const clientPubBlob = parsedClientPub.getPublicSSH();
          if (ctx.key.data.length !== clientPubBlob.length || !ctx.key.data.equals(clientPubBlob)) {
            ctx.reject(["publickey"]);
            return;
          }
          if (!ctx.signature) {
            ctx.accept();
            return;
          }
          if (ctx.blob && parsedClientPub.verify(ctx.blob, ctx.signature, ctx.key.algo)) {
            ctx.accept();
            return;
          }
        }
        ctx.reject(["publickey"]);
      });

      conn.on("ready", () => {
        conn.on("session", (accept) => {
          const session = accept();
          session.on("exec", (acceptExec) => {
            const stream = acceptExec();
            let tokenBuf = "";
            let started = false;
            let hostInstance: ReturnType<typeof createInkshineHostServer> | null = null;
            stream.on("data", (chunk: Buffer) => {
              if (started) return;
              tokenBuf += chunk.toString("utf8");
              const nl = tokenBuf.indexOf("\n");
              if (nl < 0) return;
              started = true;
              const token = tokenBuf.slice(0, nl).trim();
              // Simulate restricted authorized_keys command="..." which omits --workspace.
              hostInstance = createInkshineHostServer({
                host: "127.0.0.1",
                port: 0,
                token,
                initialWorkspaceRoot: null,
                allowedRoots: [allowedDir],
                dirs: {
                  config: path.join(tmpBase, "forced-xdg-cfg"),
                  data: path.join(tmpBase, "forced-xdg-data"),
                  cache: path.join(tmpBase, "forced-xdg-cache"),
                },
              });
              activeHostServers.push(hostInstance);
              void hostInstance.start().then((info) => {
                stream.write(`${JSON.stringify({ port: info.port })}\n`);
              });
            });
            stream.on("end", () => {
              void hostInstance?.stop().finally(() => {
                try {
                  stream.exit(0);
                  stream.close();
                } catch {
                  // Ignore already-closed channel
                }
              });
            });
          });
        });

        conn.on("tcpip", (accept, reject, info) => {
          const upstream = net.connect(info.destPort, info.destIP, () => {
            const ch = accept();
            ch.pipe(upstream);
            upstream.pipe(ch);
            ch.on("error", () => upstream.destroy());
            upstream.on("error", () => ch.destroy());
          });
          upstream.on("error", () => reject());
        });
      });
    });

    await new Promise<void>((resolve) => sshServer.listen(0, "127.0.0.1", resolve));
    const sshAddr = sshServer.address();
    if (!sshAddr || typeof sshAddr === "string") {
      throw new Error("Could not bind test SSH server");
    }

    try {
      const store = new DesktopSshStore(
        dirs,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        fakeHome,
      );
      const importedKey = store.importKeyFromPath(clientPrivPath);
      expect(importedKey.origin).toBe("imported");
      const controller = new DesktopSshController(
        store,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        "linux",
        fakeHome,
      );

      const allowedOutcome = await controller.openSshHostClient({
        request: {
          host: "127.0.0.1",
          port: sshAddr.port,
          username: "tester",
          keyId: importedKey.id,
          workspace: allowedDir,
          remotePlatform: "posix",
          trustFingerprint: hostFp,
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(allowedOutcome.client).not.toBeNull();
      expect(allowedOutcome.client?.getWorkspaceRoot()).toBe(await fs.realpath(allowedDir));
      allowedOutcome.client?.close();

      const outsideOutcome = await controller.openSshHostClient({
        request: {
          host: "127.0.0.1",
          port: sshAddr.port,
          username: "tester",
          keyId: importedKey.id,
          workspace: outsideDir,
          remotePlatform: "posix",
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(outsideOutcome.client).not.toBeNull();
      expect(outsideOutcome.client?.getWorkspaceRoot()).toBeNull();
      outsideOutcome.client?.close();
    } finally {
      for (const s of activeHostServers) {
        await s.stop();
      }
      await new Promise<void>((resolve) => sshServer.close(() => resolve()));
    }
  });

  it("persists, preserves, and resolves lastWorkspace on SSH profiles", async () => {
    const fakeHome = path.join(tmpBase, "home-last-ws");
    await fs.mkdir(fakeHome, { recursive: true });
    const store = new DesktopSshStore(
      dirs,
      { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
      fakeHome,
    );

    // Legacy profiles.json without lastWorkspace loads cleanly
    await fs.writeFile(
      path.join(dirs.data, "ssh", "profiles.json"),
      JSON.stringify([
        {
          id: "legacy-1",
          name: "Legacy",
          host: "legacy.local",
          port: 22,
          username: "alice",
          workspace: "/srv/initial",
          remotePlatform: "auto",
        },
      ]),
      "utf8",
    );
    const legacy = store.findProfile("legacy-1");
    expect(legacy?.lastWorkspace).toBeUndefined();
    expect(resolveSshConnectWorkspace(undefined, legacy)).toBe("/srv/initial");
    expect(resolveSshConnectWorkspace("/srv/explicit", legacy)).toBe("/srv/explicit");

    // saveProfile persists lastWorkspace, preserves when omitted/blank, overrides when provided
    const p1 = store.saveProfile({
      id: "p-1",
      name: "One",
      host: "one.local",
      port: 22,
      username: "alice",
      workspace: "/srv/default",
      lastWorkspace: "  /srv/recent  ",
      remotePlatform: "posix",
    });
    expect(p1.lastWorkspace).toBe("/srv/recent");
    expect(resolveSshConnectWorkspace(undefined, p1)).toBe("/srv/recent");
    expect(resolveSshConnectWorkspace("  ", p1)).toBe("/srv/recent");
    expect(resolveSshConnectWorkspace("/srv/override", p1)).toBe("/srv/override");

    const preservedOmitted = store.saveProfile({
      id: "p-1",
      name: "One Updated",
      host: "one.local",
      port: 22,
      username: "alice",
      workspace: "/srv/default",
      remotePlatform: "posix",
    });
    expect(preservedOmitted.lastWorkspace).toBe("/srv/recent");

    const preservedBlank = store.saveProfile({
      id: "p-1",
      name: "One Updated 2",
      host: "one.local",
      port: 22,
      username: "alice",
      workspace: "/srv/default",
      lastWorkspace: "   ",
      remotePlatform: "posix",
    });
    expect(preservedBlank.lastWorkspace).toBe("/srv/recent");

    const replaced = store.saveProfile({
      id: "p-1",
      name: "One Updated 3",
      host: "one.local",
      port: 22,
      username: "alice",
      workspace: "/srv/default",
      lastWorkspace: "/srv/replaced",
      remotePlatform: "posix",
    });
    expect(replaced.lastWorkspace).toBe("/srv/replaced");

    // updateProfileLastWorkspace updates in place, trims, clears on blank, and ignores unknown IDs
    const p2 = store.saveProfile({
      id: "p-2",
      name: "Two",
      host: "two.local",
      port: 2222,
      username: "bob",
      remotePlatform: "auto",
    });
    expect(store.listProfiles().map((p) => p.id)).toEqual(["p-2", "p-1", "legacy-1"]);
    const updatedP1 = store.updateProfileLastWorkspace("p-1", "  /srv/p1-new  ");
    expect(updatedP1?.lastWorkspace).toBe("/srv/p1-new");
    expect(updatedP1?.workspace).toBe("/srv/default");
    expect(store.listProfiles().map((p) => p.id)).toEqual(["p-2", "p-1", "legacy-1"]);

    const clearedP2 = store.updateProfileLastWorkspace(p2.id, "   ");
    expect(clearedP2?.lastWorkspace).toBeUndefined();
    expect(store.updateProfileLastWorkspace("missing-id", "/srv/x")).toBeNull();
    expect(store.updateProfileLastWorkspace("  ", "/srv/x")).toBeNull();
  });

  it("restores lastWorkspace on reconnect without overwriting profile workspace", async () => {
    const dirA = path.join(tmpBase, "ws-a");
    const dirB = path.join(tmpBase, "ws-b");
    const fakeHome = path.join(tmpBase, "home-reconnect-ws");
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });
    await fs.mkdir(fakeHome, { recursive: true });
    const realDirA = await fs.realpath(dirA);
    const realDirB = await fs.realpath(dirB);

    const { pair: clientPair, parsedPub: parsedClientPub } = generateValidEd25519Pair();
    const clientPrivPath = path.join(tmpBase, "client_reconnect_ed25519");
    await fs.writeFile(clientPrivPath, clientPair.private, { encoding: "utf8", mode: 0o600 });

    const { pair: hostPair, parsedPub: parsedHostPub } = generateValidEd25519Pair();
    const hostFp = sha256Fingerprint(parsedHostPub.getPublicSSH());
    const activeHostServers: Array<ReturnType<typeof createInkshineHostServer>> = [];

    const sshServer = new SshServer({ hostKeys: [hostPair.private] }, (conn) => {
      conn.on("error", () => {});
      conn.on("authentication", (ctx) => {
        if (ctx.method === "publickey") {
          const clientPubBlob = parsedClientPub.getPublicSSH();
          if (ctx.key.data.length !== clientPubBlob.length || !ctx.key.data.equals(clientPubBlob)) {
            ctx.reject(["publickey"]);
            return;
          }
          if (!ctx.signature) {
            ctx.accept();
            return;
          }
          if (ctx.blob && parsedClientPub.verify(ctx.blob, ctx.signature, ctx.key.algo)) {
            ctx.accept();
            return;
          }
        }
        ctx.reject(["publickey"]);
      });

      conn.on("ready", () => {
        conn.on("session", (accept) => {
          const session = accept();
          session.on("exec", (acceptExec) => {
            const stream = acceptExec();
            let tokenBuf = "";
            let started = false;
            let hostInstance: ReturnType<typeof createInkshineHostServer> | null = null;
            stream.on("data", (chunk: Buffer) => {
              if (started) return;
              tokenBuf += chunk.toString("utf8");
              const nl = tokenBuf.indexOf("\n");
              if (nl < 0) return;
              started = true;
              const token = tokenBuf.slice(0, nl).trim();
              hostInstance = createInkshineHostServer({
                host: "127.0.0.1",
                port: 0,
                token,
                initialWorkspaceRoot: null,
                allowedRoots: [dirA, dirB],
                dirs: {
                  config: path.join(tmpBase, "reconnect-xdg-cfg"),
                  data: path.join(tmpBase, "reconnect-xdg-data"),
                  cache: path.join(tmpBase, "reconnect-xdg-cache"),
                },
              });
              activeHostServers.push(hostInstance);
              void hostInstance.start().then((info) => {
                stream.write(`${JSON.stringify({ port: info.port })}\n`);
              });
            });
            stream.on("end", () => {
              void hostInstance?.stop().finally(() => {
                try {
                  stream.exit(0);
                  stream.close();
                } catch {
                  // Ignore already-closed channel
                }
              });
            });
          });
        });

        conn.on("tcpip", (accept, reject, info) => {
          const upstream = net.connect(info.destPort, info.destIP, () => {
            const ch = accept();
            ch.pipe(upstream);
            upstream.pipe(ch);
            ch.on("error", () => upstream.destroy());
            upstream.on("error", () => ch.destroy());
          });
          upstream.on("error", () => reject());
        });
      });
    });

    await new Promise<void>((resolve) => sshServer.listen(0, "127.0.0.1", resolve));
    const sshAddr = sshServer.address();
    if (!sshAddr || typeof sshAddr === "string") {
      throw new Error("Could not bind test SSH server");
    }

    try {
      const store = new DesktopSshStore(
        dirs,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        fakeHome,
      );
      const importedKey = store.importKeyFromPath(clientPrivPath);
      const profile = store.saveProfile({
        name: "Reconnect Box",
        host: "127.0.0.1",
        port: sshAddr.port,
        username: "tester",
        keyId: importedKey.id,
        workspace: realDirA,
        remotePlatform: "posix",
      });
      const controller = new DesktopSshController(
        store,
        { INKSHINE_CONFIG_DIR: dirs.config, INKSHINE_DATA_DIR: dirs.data },
        "linux",
        fakeHome,
      );

      // First connection opens dirA, then switches to dirB
      const firstOutcome = await controller.openSshHostClient({
        request: {
          profileId: profile.id,
          host: profile.host,
          port: profile.port,
          username: profile.username,
          keyId: profile.keyId,
          workspace: resolveSshConnectWorkspace(undefined, profile),
          remotePlatform: "posix",
          trustFingerprint: hostFp,
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(firstOutcome.client?.getWorkspaceRoot()).toBe(realDirA);

      const openB = await firstOutcome.client?.invokeRpc<
        Result<{ readonly workspaceRoot: string }, AppError>
      >("workspaces.open", { folderPath: realDirB });
      expect(openB?.ok).toBe(true);
      if (openB?.ok) {
        store.updateProfileLastWorkspace(profile.id, openB.value.workspaceRoot);
      }
      firstOutcome.client?.close();

      // Disconnect preserves configured workspace=dirA and remembers lastWorkspace=dirB
      const storedAfterSwitch = store.findProfile(profile.id);
      expect(storedAfterSwitch?.workspace).toBe(realDirA);
      expect(storedAfterSwitch?.lastWorkspace).toBe(realDirB);

      // Reconnecting resolves dirB automatically
      const secondOutcome = await controller.openSshHostClient({
        request: {
          profileId: profile.id,
          host: profile.host,
          port: profile.port,
          username: profile.username,
          keyId: profile.keyId,
          workspace: resolveSshConnectWorkspace(undefined, storedAfterSwitch),
          remotePlatform: "posix",
        },
        onExternalEvent: () => {},
        onConnectionLost: () => {},
      });
      expect(secondOutcome.client?.getWorkspaceRoot()).toBe(realDirB);
      secondOutcome.client?.close();
    } finally {
      for (const s of activeHostServers) {
        await s.stop();
      }
      await new Promise<void>((resolve) => sshServer.close(() => resolve()));
    }
  });
});
