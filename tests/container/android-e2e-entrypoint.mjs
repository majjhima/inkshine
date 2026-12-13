import { execFileSync, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";

const SERIAL = "emulator-5554";
const AVD_NAME = "inkshine_e2e";
const SYSTEM_IMAGE = "system-images;android-35;default;x86_64";
const WORKSPACE_ROOT = "/workspace";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not allocate free port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function waitForTcp(port, host = "127.0.0.1", timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ port, host });
      sock.once("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${host}:${port}`));
          return;
        }
        setTimeout(attempt, 150);
      });
    };
    attempt();
  });
}

function updateIniKeys(filePath, overrides) {
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8").split(/\r?\n/) : [];
  const remaining = new Map(Object.entries(overrides));
  const out = [];
  for (const line of existing) {
    const eq = line.indexOf("=");
    if (eq > 0) {
      const key = line.slice(0, eq).trim();
      if (remaining.has(key)) {
        out.push(`${key}=${remaining.get(key)}`);
        remaining.delete(key);
        continue;
      }
    }
    if (line.length > 0) out.push(line);
  }
  for (const [key, val] of remaining.entries()) {
    out.push(`${key}=${val}`);
  }
  fs.writeFileSync(filePath, `${out.join("\n")}\n`, "utf8");
}

function createAvd(androidEnv) {
  const avdManagerIn = "no\n";
  execFileSync("avdmanager", ["create", "avd", "--force", "-n", AVD_NAME, "-k", SYSTEM_IMAGE], {
    env: androidEnv,
    input: avdManagerIn,
    encoding: "utf8",
    stdio: ["pipe", "inherit", "inherit"],
  });
  const configPath = path.join(androidEnv.ANDROID_AVD_HOME, `${AVD_NAME}.avd`, "config.ini");
  updateIniKeys(configPath, {
    "hw.lcd.width": "1080",
    "hw.lcd.height": "2400",
    "hw.lcd.density": "420",
    "hw.ramSize": "2048",
    "hw.cpu.ncore": "4",
    "hw.keyboard": "yes",
    "hw.mainKeys": "no",
    "disk.dataPartition.size": "2048M",
  });
}

async function waitForEmulatorBoot(androidEnv, emulatorProc, emulatorLogs) {
  const deadline = Date.now() + 180_000;
  let exited = false;
  emulatorProc.once("exit", (code) => {
    exited = true;
    emulatorLogs.push(`[emulator exited with code ${code}]`);
  });

  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Android emulator exited early:\n${emulatorLogs.slice(-40).join("\n")}`);
    }
    try {
      const state = execFileSync("adb", ["-s", SERIAL, "get-state"], {
        env: androidEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      }).trim();
      if (state === "device") {
        const bootDone = execFileSync(
          "adb",
          ["-s", SERIAL, "shell", "getprop sys.boot_completed"],
          {
            env: androidEnv,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 3000,
          },
        ).trim();
        if (bootDone === "1") {
          const pmReady = execFileSync("adb", ["-s", SERIAL, "shell", "pm path android"], {
            env: androidEnv,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5000,
          }).trim();
          if (pmReady.startsWith("package:")) {
            for (const setting of [
              "settings put global window_animation_scale 0",
              "settings put global transition_animation_scale 0",
              "settings put global animator_duration_scale 0",
              "wm dismiss-keyguard",
            ]) {
              execFileSync("adb", ["-s", SERIAL, "shell", setting], {
                env: androidEnv,
                stdio: "ignore",
                timeout: 5000,
              });
            }
            return;
          }
        }
      }
    } catch {
      // Continue polling until emulator finishes booting
    }
    await sleep(1000);
  }
  throw new Error(
    `Timed out waiting for Android emulator boot.\n${emulatorLogs.slice(-40).join("\n")}`,
  );
}

async function setupLocalSshServer(sshUser) {
  const sshBase = "/tmp/e2e-ssh";
  const configDir = path.join(sshBase, "config");
  const dataDir = path.join(sshBase, "data");
  const cacheDir = path.join(sshBase, "cache");
  const workspaceDir = path.join(sshBase, "workspace");
  fs.rmSync(sshBase, { recursive: true, force: true });
  for (const d of [configDir, dataDir, cacheDir, workspaceDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  fs.writeFileSync(
    path.join(workspaceDir, "ssh-note.md"),
    "# SSH Note\r\n\r\nConnected via built-in Kotlin SSH client.\r\n",
    "utf8",
  );

  const uid = Number.parseInt(execFileSync("id", ["-u", sshUser], { encoding: "utf8" }).trim(), 10);
  const gid = Number.parseInt(execFileSync("id", ["-g", sshUser], { encoding: "utf8" }).trim(), 10);

  const password = crypto.randomBytes(16).toString("hex");
  execFileSync("chpasswd", { input: `${sshUser}:${password}\n`, encoding: "utf8" });

  const shimDir = `/home/${sshUser}/.local/bin`;
  fs.mkdirSync(shimDir, { recursive: true });
  const shimPath = path.join(shimDir, "inkshine-host");
  fs.writeFileSync(
    shimPath,
    [
      "#!/bin/sh",
      `export INKSHINE_CONFIG_DIR=${configDir}`,
      `export INKSHINE_DATA_DIR=${dataDir}`,
      `export INKSHINE_CACHE_DIR=${cacheDir}`,
      `exec /usr/local/bin/node ${WORKSPACE_ROOT}/packages/host-server/dist/inkshine-host.cjs "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  fs.chmodSync(shimPath, 0o755);

  const chownRecursive = (dir) => {
    fs.chownSync(dir, uid, gid);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) chownRecursive(abs);
      else fs.chownSync(abs, uid, gid);
    }
  };
  chownRecursive(sshBase);
  chownRecursive(`/home/${sshUser}/.local`);

  const hostKeyPath = path.join(sshBase, "ssh_host_ed25519_key");
  execFileSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", hostKeyPath, "-q"]);
  const fpOut = execFileSync("ssh-keygen", ["-lf", `${hostKeyPath}.pub`, "-E", "sha256"], {
    encoding: "utf8",
  });
  const fpMatch = fpOut.match(/(SHA256:\S+)/);
  if (!fpMatch) {
    throw new Error(`Could not extract SSH host fingerprint from: ${fpOut}`);
  }
  const fingerprint = fpMatch[1];

  const port = await getFreePort();
  const sshdConfigPath = path.join(sshBase, "sshd_config");
  const pidFile = path.join(sshBase, "sshd.pid");
  fs.writeFileSync(
    sshdConfigPath,
    [
      `Port ${port}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${hostKeyPath}`,
      `PidFile ${pidFile}`,
      "AuthorizedKeysFile none",
      "PasswordAuthentication yes",
      "KbdInteractiveAuthentication yes",
      "UsePAM no",
      "PermitRootLogin no",
      `AllowUsers ${sshUser}`,
      "AllowTcpForwarding yes",
      "GatewayPorts no",
      "StrictModes no",
      "Subsystem sftp internal-sftp",
      "",
    ].join("\n"),
    "utf8",
  );

  const sshdLogs = [];
  const sshdProc = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", sshdConfigPath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  sshdProc.stdout.on("data", (d) => sshdLogs.push(d.toString("utf8")));
  sshdProc.stderr.on("data", (d) => sshdLogs.push(d.toString("utf8")));

  try {
    await waitForTcp(port, "127.0.0.1", 10_000);
  } catch (err) {
    throw new Error(
      `sshd failed to listen on 127.0.0.1:${port}: ${err.message}\n${sshdLogs.join("")}`,
    );
  }

  return {
    sshdProc,
    port,
    user: sshUser,
    password,
    fingerprint,
    workspaceDir,
    configDir,
    dataDir,
    cacheDir,
    cleanup() {
      sshdProc.kill("SIGTERM");
      fs.rmSync(sshBase, { recursive: true, force: true });
    },
  };
}

async function main() {
  const forwardedArgs = process.argv.slice(2);
  const androidHome = "/tmp/android-home";
  const avdHome = path.join(androidHome, ".android", "avd");
  fs.rmSync(androidHome, { recursive: true, force: true });
  fs.mkdirSync(avdHome, { recursive: true });

  const androidEnv = {
    ...process.env,
    HOME: androidHome,
    ANDROID_USER_HOME: path.join(androidHome, ".android"),
    ANDROID_AVD_HOME: avdHome,
    ANDROID_EMULATOR_HOME: path.join(androidHome, ".android"),
  };

  console.log(`Creating headless AVD (${AVD_NAME})...`);
  createAvd(androidEnv);

  // Start ADB before emulator so ~/.android/adbkey is trusted on boot without prompts.
  execFileSync("adb", ["start-server"], { env: androidEnv, stdio: "inherit" });

  const emulatorLogs = [];
  const emulatorProc = spawn(
    "emulator",
    [
      "-avd",
      AVD_NAME,
      "-no-window",
      "-no-audio",
      "-no-boot-anim",
      "-no-snapshot",
      "-wipe-data",
      "-gpu",
      "swiftshader_indirect",
      "-memory",
      "2048",
      "-cores",
      "4",
      "-netdelay",
      "none",
      "-netspeed",
      "full",
      "-port",
      "5554",
    ],
    {
      env: androidEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  emulatorProc.stdout.on("data", (d) => emulatorLogs.push(d.toString("utf8").trimEnd()));
  emulatorProc.stderr.on("data", (d) => emulatorLogs.push(d.toString("utf8").trimEnd()));

  let sshSetup = null;
  let exitCode = 1;

  try {
    console.log("Waiting for headless Android 15 emulator to boot...");
    await waitForEmulatorBoot(androidEnv, emulatorProc, emulatorLogs);
    console.log("Headless emulator ready; starting loopback SSH server...");
    sshSetup = await setupLocalSshServer("inkshine-ssh");

    const testArgs = [
      path.join(WORKSPACE_ROOT, "tests", "e2e-android-waydroid.mjs"),
      "--serial",
      SERIAL,
      "--apk",
      path.join(
        WORKSPACE_ROOT,
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "debug",
        "app-debug.apk",
      ),
      ...forwardedArgs,
    ];

    exitCode = await new Promise((resolve) => {
      const child = spawn(process.execPath, testArgs, {
        cwd: WORKSPACE_ROOT,
        stdio: "inherit",
        env: {
          ...androidEnv,
          INKSHINE_E2E_SSH_PORT: String(sshSetup.port),
          INKSHINE_E2E_SSH_USER: sshSetup.user,
          INKSHINE_E2E_SSH_PASSWORD: sshSetup.password,
          INKSHINE_E2E_SSH_FINGERPRINT: sshSetup.fingerprint,
          INKSHINE_E2E_SSH_WORKSPACE: sshSetup.workspaceDir,
          INKSHINE_E2E_SSH_CONFIG_DIR: sshSetup.configDir,
          INKSHINE_E2E_SSH_DATA_DIR: sshSetup.dataDir,
          INKSHINE_E2E_SSH_CACHE_DIR: sshSetup.cacheDir,
        },
      });
      child.on("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    sshSetup?.cleanup();
    try {
      execFileSync("adb", ["-s", SERIAL, "emu", "kill"], {
        env: androidEnv,
        stdio: "ignore",
        timeout: 5000,
      });
    } catch {
      // Fallback signal below
    }
    emulatorProc.kill("SIGTERM");
    try {
      execFileSync("adb", ["kill-server"], { env: androidEnv, stdio: "ignore", timeout: 3000 });
    } catch {
      // Ignore cleanup error
    }
    fs.rmSync(androidHome, { recursive: true, force: true });
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
