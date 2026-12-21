#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { USAGE, parseArgs } from "./args.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shellDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(shellDir, "..", "..");

function getSocketPath() {
  if (process.env.INKSHINE_SOCKET_PATH) return process.env.INKSHINE_SOCKET_PATH;
  if (process.platform === "win32") {
    const user = os.userInfo().username.replace(/[^a-zA-Z0-9_-]/g, "_");
    return `\\\\.\\pipe\\inkshine-${user}`;
  }
  const baseDir = process.env.XDG_RUNTIME_DIR || os.tmpdir();
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(baseDir, `inkshine-${uid}.sock`);
}

function sendWarmOpen(socketPath, payload) {
  return new Promise((resolve) => {
    const conn = net.createConnection(socketPath);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      conn.destroy();
      resolve(ok);
    };
    conn.setTimeout(350, () => finish(false));
    conn.on("error", () => finish(false));
    conn.on("connect", () => conn.write(`${JSON.stringify(payload)}\n`));
    conn.on("data", (buf) => finish(buf.toString("utf8").includes('"ok":true')));
  });
}

function findElectronBin() {
  const candidates = [
    process.env.INKSHINE_ELECTRON_BIN,
    path.join(repoRoot, "node_modules", ".bin", "electron"),
    // Arch's `electron` package always points at its newest electronNN.
    "/usr/bin/electron",
    "/usr/bin/electron45",
    "/usr/bin/electron44",
    "/usr/bin/electron43",
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function readBuiltVersion() {
  const versionFile = path.join(shellDir, "dist", "version.json");
  if (fs.existsSync(versionFile)) {
    try {
      const info = JSON.parse(fs.readFileSync(versionFile, "utf8"));
      if (typeof info.version === "string" && info.version.trim()) {
        return info.version.trim();
      }
    } catch {
      // Fall back to package.json
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(shellDir, "package.json"), "utf8"));
  return typeof pkg.version === "string" ? pkg.version : "0.0.0-dev";
}

function probeElectronRuntime(electronBin) {
  if (electronBin) {
    try {
      const probe = execFileSync(
        electronBin,
        [
          "-e",
          'const v=process.versions;if(v&&v.electron){const p=["Electron "+v.electron];if(v.chrome)p.push("Chromium "+v.chrome);if(v.node)p.push("Node "+v.node);console.log(p.join(" \\u00b7 "));}',
        ],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          encoding: "utf8",
          timeout: 2000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      if (probe.startsWith("Electron ")) {
        return probe;
      }
    } catch {
      // Fall back to current Node version
    }
  }
  return process.versions.node ? `Node ${process.versions.node}` : "";
}

async function main() {
  const cwd = process.cwd();
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (parsed.version) {
    const version = readBuiltVersion();
    const platformLabel =
      process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
    const distributionLabel = shellDir.startsWith("/usr/lib/inkshine")
      ? "Installed"
      : "Development";
    const runtimeSummary = probeElectronRuntime(findElectronBin());
    const lines = [`Inkshine v${version}`, `Platform: ${platformLabel} (${distributionLabel})`];
    if (runtimeSummary) {
      lines.push(`Runtime: ${runtimeSummary}`);
    }
    lines.push("License: MIT", "Copyright: Copyright © 2026 Matthew S. Moore");
    console.log(lines.join("\n"));
    process.exit(0);
  }
  if (parsed.error) {
    console.error(`inkshine: ${parsed.error}\nTry 'inkshine --help' for usage.`);
    process.exit(2);
  }
  const { targets } = parsed;
  const payload = { type: "open", cwd, targets };

  // Fast path (~15-25 ms): hand off directly to running inkshine instance via Unix socket
  const socketPath = getSocketPath();
  if (await sendWarmOpen(socketPath, payload)) {
    process.exit(0);
  }

  const electronBin = findElectronBin();
  if (!electronBin) {
    console.error(
      "inkshine: Could not find an Electron binary. Set INKSHINE_ELECTRON_BIN or install electron.",
    );
    process.exit(1);
  }

  const mainBundle = path.join(shellDir, "dist", "main.cjs");
  if (!fs.existsSync(mainBundle)) {
    console.error(`inkshine: Missing ${mainBundle}. Run "pnpm build" first.`);
    process.exit(1);
  }

  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...spawnEnv } = process.env;
  const child = spawn(
    electronBin,
    [mainBundle, `--inkshine-cwd=${cwd}`, `--inkshine-targets=${JSON.stringify(targets)}`],
    {
      detached: true,
      stdio: "ignore",
      env: spawnEnv,
    },
  );
  child.unref();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
