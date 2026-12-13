import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

export interface CliOpenMessage {
  readonly type: "open";
  readonly cwd: string;
  readonly targets: readonly string[];
}

export function getControlSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.INKSHINE_SOCKET_PATH) return env.INKSHINE_SOCKET_PATH;
  if (process.platform === "win32") {
    const user = os.userInfo().username.replace(/[^a-zA-Z0-9_-]/g, "_");
    return `\\\\.\\pipe\\inkshine-${user}`;
  }
  const baseDir = env.XDG_RUNTIME_DIR || os.tmpdir();
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(baseDir, `inkshine-${uid}.sock`);
}

export function startControlServer(
  socketPath: string,
  onOpen: (msg: CliOpenMessage) => void,
): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32" && fs.existsSync(socketPath)) {
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // Ignore stale socket unlink error
      }
    }

    const server = net.createServer((conn) => {
      let buffer = "";
      conn.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const newlineIdx = buffer.indexOf("\n");
        if (newlineIdx < 0) return;
        const rawLine = buffer.slice(0, newlineIdx);
        try {
          const parsed = JSON.parse(rawLine) as CliOpenMessage;
          if (parsed && parsed.type === "open" && Array.isArray(parsed.targets)) {
            onOpen(parsed);
            conn.end('{"ok":true}\n');
            return;
          }
        } catch {
          // Malformed payload
        }
        conn.end('{"ok":false}\n');
      });
    });

    server.on("error", reject);
    server.listen(socketPath, () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {
          // Best-effort owner-only permissions
        }
      }
      resolve(server);
    });
  });
}

export function trySendToRunningInstance(
  socketPath: string,
  msg: CliOpenMessage,
  timeoutMs = 500,
): Promise<boolean> {
  return new Promise((resolve) => {
    const client = net.createConnection(socketPath);
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      client.destroy();
      resolve(ok);
    };

    client.setTimeout(timeoutMs, () => finish(false));
    client.on("error", () => finish(false));
    client.on("connect", () => {
      client.write(`${JSON.stringify(msg)}\n`);
    });
    client.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      finish(text.includes('"ok":true'));
    });
  });
}
