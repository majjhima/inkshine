import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_PACKAGE = "dev.inkshine.app.debug";
const APP_ACTIVITY = "dev.inkshine.app.MainActivity";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function assert(cond, message) {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCliArgs(argv) {
  const opts = {
    serial: process.env.ANDROID_SERIAL ?? null,
    apk: path.resolve(rootDir, "android/app/build/outputs/apk/debug/app-debug.apk"),
    skipInstall: false,
    screenshot: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--skip-install") {
      opts.skipInstall = true;
    } else if (arg === "--serial" && argv[i + 1]) {
      opts.serial = argv[i + 1];
      i += 1;
    } else if (arg === "--apk" && argv[i + 1]) {
      opts.apk = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--screenshot" && argv[i + 1]) {
      opts.screenshot = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return opts;
}

function runAdb(serial, args, options = {}) {
  const fullArgs = serial ? ["-s", serial, ...args] : args;
  return execFileSync("adb", fullArgs, {
    encoding: options.encoding ?? "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: options.timeoutMs ?? 20000,
  });
}

function runAdbShell(serial, command) {
  return runAdb(serial, ["shell", command]);
}

function wakeWaydroidIfFrozen() {
  let statusOut = "";
  try {
    statusOut = execFileSync("waydroid", ["status"], { encoding: "utf8", timeout: 5000 });
  } catch {
    return false;
  }
  if (!/Container:\s*FROZEN/.test(statusOut)) {
    return false;
  }
  try {
    execFileSync("waydroid", ["app", "launch", "com.android.settings"], {
      encoding: "utf8",
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

function installDebugApk(serial, apkPath) {
  try {
    runAdb(serial, ["install", "-r", "-d", apkPath], { timeoutMs: 45000 });
  } catch (err) {
    const details = `${String(err?.stderr ?? "")}\n${String(err?.message ?? "")}`;
    if (APP_PACKAGE.endsWith(".debug") && details.includes("INSTALL_FAILED_UPDATE_INCOMPATIBLE")) {
      console.log(`Replacing existing ${APP_PACKAGE} with mismatched debug signature...`);
      runAdb(serial, ["uninstall", APP_PACKAGE], { timeoutMs: 20000 });
      runAdb(serial, ["install", "-r", "-d", apkPath], { timeoutMs: 45000 });
      return;
    }
    throw err;
  }
}

async function resolveAdbSerial(preferredSerial) {
  if (preferredSerial) {
    if (preferredSerial.includes(":")) {
      execFileSync("adb", ["connect", preferredSerial], { encoding: "utf8" });
    }
    return preferredSerial;
  }

  const listDevices = () => {
    const out = execFileSync("adb", ["devices"], { encoding: "utf8" });
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("List of devices"))
      .map((line) => {
        const [serial, state] = line.split(/\s+/);
        return { serial, state };
      });
  };
  const findOnline = () => listDevices().find((d) => d.state === "device")?.serial ?? null;
  const assertNotUnauthorized = (targetSerial) => {
    const entry = listDevices().find(
      (d) => d.state === "unauthorized" && (!targetSerial || d.serial === targetSerial),
    );
    if (entry) {
      throw new Error(
        `ADB device ${entry.serial} is unauthorized. Accept the "Allow USB debugging?" prompt inside Waydroid/Android (check "Always allow from this computer") and re-run.`,
      );
    }
  };

  const existing = findOnline();
  if (existing) {
    return existing;
  }
  assertNotUnauthorized(null);

  let containerIp = null;
  const ipDeadline = Date.now() + 10000;
  while (Date.now() < ipDeadline) {
    let waydroidOut = "";
    try {
      waydroidOut = execFileSync("waydroid", ["status"], { encoding: "utf8", timeout: 5000 });
    } catch {
      throw new Error(
        "No ADB device attached and `waydroid status` failed. Start Waydroid or pass --serial <adb-serial>.",
      );
    }
    const ipMatch = waydroidOut.match(/IP address:\s*(\S+)/);
    if (ipMatch && ipMatch[1] !== "UNKNOWN") {
      containerIp = ipMatch[1];
      break;
    }
    if (/Session:\s*STOPPED/.test(waydroidOut)) {
      throw new Error(
        "No ADB device attached and Waydroid session is STOPPED. Start `waydroid session start` first.",
      );
    }
    await sleep(400);
  }
  if (!containerIp) {
    throw new Error(
      "No ADB device attached and Waydroid did not report an IP address within 10s. Start `waydroid session start` first.",
    );
  }
  const target = `${containerIp}:5555`;
  execFileSync("adb", ["connect", target], { encoding: "utf8", timeout: 10000 });
  const adbDeadline = Date.now() + 5000;
  while (Date.now() < adbDeadline) {
    const connected = findOnline();
    if (connected) {
      return connected;
    }
    await sleep(300);
  }
  assertNotUnauthorized(target);
  throw new Error(`Connected to ${target} but adb devices did not reach online state within 5s.`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not resolve free TCP port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function parseViewHierarchy(dumpText) {
  const blocks = [];
  const lines = dumpText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const headerMatch = lines[i].match(/^(\s*)View Hierarchy:\s*$/);
    if (!headerMatch) continue;

    const baseIndent = headerMatch[1].length;
    const stack = [];
    const nodes = [];

    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (!line.trim()) continue;
      const indentMatch = line.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;
      if (indent <= baseIndent) {
        break;
      }

      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      const parent = stack.length > 0 ? stack[stack.length - 1] : { absLeft: 0, absTop: 0 };

      const nodeMatch = line.match(
        /^\s*([^\s{@]+)(?:@\S+|\{([0-9a-fA-F]+)\s+([VIG])(\S*)\s+\S+\s+(-?\d+),(-?\d+)-(-?\d+),(-?\d+)([^}]*)\})/,
      );
      if (!nodeMatch) {
        stack.push({ indent, absLeft: parent.absLeft, absTop: parent.absTop });
        continue;
      }

      const className = nodeMatch[1];
      if (!nodeMatch[2]) {
        stack.push({ indent, absLeft: parent.absLeft, absTop: parent.absTop });
        continue;
      }

      const visibility = nodeMatch[3];
      const localLeft = Number.parseInt(nodeMatch[5], 10);
      const localTop = Number.parseInt(nodeMatch[6], 10);
      const localRight = Number.parseInt(nodeMatch[7], 10);
      const localBottom = Number.parseInt(nodeMatch[8], 10);
      const tail = nodeMatch[9] ?? "";

      const absLeft = parent.absLeft + localLeft;
      const absTop = parent.absTop + localTop;
      const absRight = parent.absLeft + localRight;
      const absBottom = parent.absTop + localBottom;

      const node = {
        className,
        visible: visibility === "V",
        visibility,
        left: absLeft,
        top: absTop,
        right: absRight,
        bottom: absBottom,
        width: absRight - absLeft,
        height: absBottom - absTop,
        id: tail.match(/(android:id\/\S+|app:id\/\S+)/)?.[1] ?? null,
      };
      nodes.push(node);
      stack.push({ indent, absLeft, absTop });
    }

    if (nodes.length > 0) {
      blocks.push(nodes);
    }
  }

  return blocks.find((block) => block.some((n) => n.className === "android.webkit.WebView")) ?? [];
}

function parseWindowAndInsetInfo(windowDump, displayDump) {
  const pkgIndex = windowDump.indexOf(APP_PACKAGE);
  const snippet = pkgIndex >= 0 ? windowDump.slice(pkgIndex, pkgIndex + 3000) : "";
  const windowingMode = snippet.match(/mWindowingMode=(\w+)/)?.[1] ?? "unknown";
  const frameTopMatch = snippet.match(/Frames:\s*parent=\[\d+,(-?\d+)\]/);
  const windowFrameTop = frameTopMatch ? Number.parseInt(frameTopMatch[1], 10) : null;

  const statusMatch = displayDump.match(
    /InsetsSource[^;\n]*type=(?:ITYPE_STATUS_BAR|statusBars)\s+frame=\[\d+,(\d+)\]\[\d+,(\d+)\]\s+visible=(true|false)/,
  );
  const statusBarVisible = statusMatch ? statusMatch[3] === "true" : false;
  const statusBarHeight = statusMatch
    ? Number.parseInt(statusMatch[2], 10) - Number.parseInt(statusMatch[1], 10)
    : 0;

  return { windowingMode, windowFrameTop, statusBarVisible, statusBarHeight };
}

class CdpClient {
  #ws;
  #nextId = 1;
  #pending = new Map();

  constructor(wsUrl) {
    this.#ws = new WebSocket(wsUrl);
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(new Error(`CDP WebSocket error: ${err?.message ?? String(err)}`));
      };
      const cleanup = () => {
        this.#ws.removeEventListener("open", onOpen);
        this.#ws.removeEventListener("error", onError);
      };
      this.#ws.addEventListener("open", onOpen);
      this.#ws.addEventListener("error", onError);
    });

    const rejectAllPending = (message) => {
      if (this.#pending.size === 0) return;
      const err = new Error(message);
      for (const entry of this.#pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.#pending.clear();
    };

    this.#ws.addEventListener("close", () => {
      rejectAllPending("CDP WebSocket closed (target WebView may have crashed)");
    });
    this.#ws.addEventListener("error", () => {
      rejectAllPending("CDP WebSocket closed (target WebView may have crashed)");
    });

    this.#ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === "number" && this.#pending.has(msg.id)) {
        const entry = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    });
  }

  call(method, params = {}, timeoutMs = 15000) {
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) {
          reject(new Error(`CDP call timed out after ${timeoutMs}ms (${method})`));
        }
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.call("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        "Unknown WebView evaluation exception";
      throw new Error(`WebView evaluation failed: ${text}`);
    }
    return res?.result?.value;
  }

  async waitFor(expression, description, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    let lastValue;
    while (Date.now() < deadline) {
      lastValue = await this.evaluate(expression);
      if (lastValue) {
        return lastValue;
      }
      await sleep(150);
    }
    throw new Error(`Timed out waiting for ${description} (last=${JSON.stringify(lastValue)})`);
  }

  close() {
    try {
      this.#ws.close();
    } catch {
      // Ignore close error on teardown
    }
  }
}

async function spawnHostServer(workspaceDir, envDirs, port, token) {
  const hostBundle = path.resolve(rootDir, "packages/host-server/dist/inkshine-host.cjs");
  if (!fs.existsSync(hostBundle)) {
    execFileSync("node", ["packages/host-server/scripts/build.mjs"], {
      cwd: rootDir,
      stdio: "inherit",
    });
  }

  const child = spawn(
    process.execPath,
    [
      hostBundle,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--token",
      token,
      "--workspace",
      workspaceDir,
      "--print-ready",
    ],
    {
      cwd: rootDir,
      env: {
        ...process.env,
        HOME: workspaceDir,
        INKSHINE_CONFIG_DIR: envDirs.configDir,
        INKSHINE_DATA_DIR: envDirs.dataDir,
        INKSHINE_CACHE_DIR: envDirs.cacheDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let readyOut = "";
  let stderrOut = "";
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`host-server startup timeout. stderr: ${stderrOut}`));
    }, 10000);
    child.stdout.on("data", (chunk) => {
      readyOut += chunk.toString();
      for (const line of readyOut.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (typeof parsed?.port === "number") {
            clearTimeout(timeout);
            resolve();
            return;
          }
        } catch {
          // Wait for complete line
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrOut += chunk.toString();
    });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`host-server exited early (${code}). stderr: ${stderrOut}`));
    });
  });

  return child;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const wokeSettings = opts.serial ? false : wakeWaydroidIfFrozen();
  const serial = await resolveAdbSerial(opts.serial);

  const androidRelease = runAdbShell(serial, "getprop ro.build.version.release").trim();
  const androidSdk = runAdbShell(serial, "getprop ro.build.version.sdk").trim();
  const flavor = runAdbShell(serial, "getprop ro.build.flavor").trim();
  const playPkg = runAdbShell(serial, "pm list packages com.android.vending").trim();
  console.log(
    `Target ${serial}: Android ${androidRelease} (SDK ${androidSdk}), flavor=${flavor}, Google Play=${playPkg ? "installed" : "none (Play-free)"}`,
  );

  let cdpPort = null;
  let hostPort = null;
  let sshReversePort = null;
  let hostChild = null;
  let cdp = null;
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "inkshine-waydroid-e2e-"));

  try {
    if (!opts.skipInstall) {
      assert(
        fs.existsSync(opts.apk),
        `APK not found at ${opts.apk}. Run pnpm android:build first.`,
      );
      console.log(`Installing ${opts.apk}...`);
      installDebugApk(serial, opts.apk);
    }

    runAdbShell(serial, `am force-stop ${APP_PACKAGE}`);
    runAdbShell(serial, `am start -W -n ${APP_PACKAGE}/${APP_ACTIVITY}`);
    if (wokeSettings) {
      runAdbShell(serial, "am force-stop com.android.settings");
    }

    let pid = null;
    let nodes = [];
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const rawPid = runAdbShell(serial, `pidof ${APP_PACKAGE} || true`).trim();
      const firstPid = rawPid ? rawPid.split(/\s+/)[0] : "";
      const actDump = runAdbShell(serial, `dumpsys activity ${APP_PACKAGE}`);
      const parsed = parseViewHierarchy(actDump);
      const webView = parsed.find((n) => n.className === "android.webkit.WebView");
      if (firstPid && webView && webView.width > 0 && webView.height > 0) {
        pid = firstPid;
        nodes = parsed;
        break;
      }
      await sleep(250);
    }

    assert(pid, `Timed out waiting for ${APP_PACKAGE} process & non-zero WebView`);
    // Allow one extra layout pass for ViewTreeObserver / WindowInsetsCompat if needed
    const settleDeadline = Date.now() + 2500;
    while (Date.now() < settleDeadline) {
      const wv = nodes.find((n) => n.className === "android.webkit.WebView");
      const cap = nodes.find((n) => n.id === "android:id/caption");
      if (!(cap?.visible && cap.height > 0 && wv && wv.top < cap.bottom)) {
        break;
      }
      await sleep(250);
      nodes = parseViewHierarchy(runAdbShell(serial, `dumpsys activity ${APP_PACKAGE}`));
    }
    const webViewRect = nodes.find((n) => n.className === "android.webkit.WebView");
    const captionRect = nodes.find((n) => n.id === "android:id/caption");
    const windowDump = runAdbShell(serial, "dumpsys window windows");
    const displayDump = runAdbShell(serial, "dumpsys window displays");
    const insets = parseWindowAndInsetInfo(windowDump, displayDump);

    console.log(
      `View geometry: mode=${insets.windowingMode}, webView=${JSON.stringify(webViewRect)}, caption=${JSON.stringify(captionRect ?? null)}`,
    );

    if (captionRect?.visible && captionRect.height > 0) {
      assert(
        webViewRect.top >= captionRect.bottom,
        `WebView overlaps Android caption bar: webView.top=${webViewRect.top} < caption.bottom=${captionRect.bottom}`,
      );
    }
    if (
      insets.windowingMode === "fullscreen" &&
      insets.windowFrameTop === 0 &&
      insets.statusBarVisible
    ) {
      assert(
        webViewRect.top >= insets.statusBarHeight,
        `WebView overlaps status bar: webView.top=${webViewRect.top} < statusBarHeight=${insets.statusBarHeight}`,
      );
    }
    console.log("PASS Check 1: Native View Hierarchy clears caption / system bars");

    // Check 2: Attach DevTools CDP and inspect live topbar geometry + hit-testing
    cdpPort = await getFreePort();
    runAdb(serial, ["forward", `tcp:${cdpPort}`, `localabstract:webview_devtools_remote_${pid}`]);

    let target = null;
    const cdpDeadline = Date.now() + 10000;
    while (Date.now() < cdpDeadline) {
      try {
        const resp = await fetch(`http://127.0.0.1:${cdpPort}/json`);
        if (resp.ok) {
          const targets = await resp.json();
          target = targets.find(
            (t) =>
              typeof t.url === "string" &&
              t.url.includes("appassets.androidplatform.net/assets/www/index.html") &&
              t.webSocketDebuggerUrl,
          );
          if (target) break;
        }
      } catch {
        // Retry while WebView DevTools binds
      }
      await sleep(200);
    }
    assert(target, "Could not locate WebView DevTools target for Inkshine");

    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.waitFor(
      'Boolean(window.__inkshineAndroidNative && document.querySelector(".topbar"))',
      "Inkshine WebView UI initialization",
      10000,
    );
    // Wait for cold-start onMount async init (restoreSession -> openWorkspaceSelector) and dismiss cleanly
    const modalWaitDeadline = Date.now() + 2500;
    while (Date.now() < modalWaitDeadline) {
      const hasModal = await cdp.evaluate(
        'Boolean(document.querySelector(".palette-backdrop, .conn-backdrop"))',
      );
      if (hasModal) {
        await cdp.evaluate("window.__inkshineAndroidHandleBack?.()");
        await sleep(150);
        const stillOpen = await cdp.evaluate(
          'Boolean(document.querySelector(".palette-backdrop, .conn-backdrop"))',
        );
        if (!stillOpen) break;
      } else {
        const hasEditor = await cdp.evaluate('Boolean(document.querySelector(".cm-editor"))');
        if (hasEditor) break;
      }
      await sleep(150);
    }

    const topbarCheck = await cdp.evaluate(`(() => {
      const topbar = document.querySelector(".topbar");
      if (!topbar) return { ok: false, reason: "missing .topbar" };
      const topbarRect = topbar.getBoundingClientRect();
      const buttons = Array.from(topbar.querySelectorAll("button")).filter((btn) => {
        const r = btn.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const failures = [];
      for (const btn of buttons) {
        const r = btn.getBoundingClientRect();
        if (r.top < 0 || r.left < 0 || r.right > window.innerWidth + 1 || r.bottom > topbarRect.bottom + 2) {
          failures.push({ label: btn.getAttribute("aria-label") || btn.textContent?.trim(), reason: "out of bounds", rect: r.toJSON() });
          continue;
        }
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (!hit || (hit !== btn && !btn.contains(hit))) {
          failures.push({
            label: btn.getAttribute("aria-label") || btn.textContent?.trim(),
            reason: "occluded",
            hit: hit?.tagName,
            hitClass: hit?.className,
            hitText: hit?.textContent?.slice(0, 60),
          });
        }
      }
      return {
        ok: topbarRect.top >= 0 && topbarRect.height >= 36 && buttons.length >= 2 && failures.length === 0,
        topbarRect: topbarRect.toJSON(),
        buttonCount: buttons.length,
        failures,
      };
    })()`);
    assert(topbarCheck.ok, `Topbar hit-test failed: ${JSON.stringify(topbarCheck)}`);
    console.log(
      `PASS Check 2: WebView .topbar clear & clickable (${topbarCheck.buttonCount} buttons verified)`,
    );

    // Check 3: Connect live Android WebView to isolated loopback host-server over adb reverse
    const workspaceDir = path.join(tmpBase, "workspace");
    const envDirs = {
      configDir: path.join(tmpBase, "config"),
      dataDir: path.join(tmpBase, "data"),
      cacheDir: path.join(tmpBase, "cache"),
    };
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(envDirs.configDir, { recursive: true });
    fs.mkdirSync(envDirs.dataDir, { recursive: true });
    fs.mkdirSync(envDirs.cacheDir, { recursive: true });

    const notePath = path.join(workspaceDir, "notes.md");
    const initialCrlf = "# Hello Waydroid\r\n\r\n**Bold** text.\r\n";
    fs.writeFileSync(notePath, initialCrlf, "utf8");

    const nextHostPort = await getFreePort();
    const token = crypto.randomBytes(24).toString("hex");
    hostChild = await spawnHostServer(workspaceDir, envDirs, nextHostPort, token);
    runAdb(serial, ["reverse", `tcp:${nextHostPort}`, `tcp:${nextHostPort}`]);
    hostPort = nextHostPort;

    // Open Host & Storage modal and connect
    await cdp.evaluate('document.querySelector("button.status-btn.status-host")?.click()');
    await cdp.waitFor('Boolean(document.querySelector(".conn-box"))', "ConnectionDialog open");
    await cdp.evaluate(`(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      const setVal = (el, val) => {
        setter.call(el, val);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const urlInput = document.querySelector('input[aria-label="Remote host URL"]');
      const tokenInput = document.querySelector('input[aria-label="Remote host bearer token"]');
      setVal(urlInput, ${JSON.stringify(`http://127.0.0.1:${hostPort}`)});
      setVal(tokenInput, ${JSON.stringify(token)});
      const btn = Array.from(document.querySelectorAll(".conn-box button")).find((b) => b.textContent?.includes("Connect Remote"));
      btn?.click();
    })()`);

    await cdp.waitFor(
      `(() => {
        const btn = Array.from(document.querySelectorAll(".conn-box button")).find((b) => b.textContent?.includes("Open This Folder"));
        return Boolean(btn && !btn.disabled);
      })()`,
      "Open This Folder enabled",
      10000,
    );
    await cdp.evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll(".conn-box button")).find((b) => b.textContent?.includes("Open This Folder"));
      btn?.click();
    })()`);

    // Wait for async openWorkspace() to complete (flashStatus "Opened ..." runs AFTER closeDrawerIfCompact)
    await cdp.waitFor(
      `Boolean(!document.querySelector(".conn-box") && document.querySelector(".status-notice")?.textContent?.includes("Opened "))`,
      "workspace opened in UI",
      10000,
    );

    // Ensure sidebar is visible (compact drawer mode closes on openWorkspace completion)
    if (!(await cdp.evaluate('Boolean(document.querySelector(".sidebar"))'))) {
      await cdp.evaluate(
        "document.querySelector('button[aria-label=\"Toggle sidebar\"]')?.click()",
      );
    }
    try {
      await cdp.waitFor(
        `Boolean(Array.from(document.querySelectorAll(".tree-row")).find((el) => el.textContent?.includes("notes.md")))`,
        "notes.md in sidebar tree",
        10000,
      );
    } catch (err) {
      const diag = await cdp.evaluate(`({
        sidebar: Boolean(document.querySelector(".sidebar")),
        rootLabel: document.querySelector(".sidebar-root-label")?.textContent ?? null,
        statusNotice: document.querySelector(".status-notice")?.textContent ?? null,
        treeRows: Array.from(document.querySelectorAll(".tree-row")).map((el) => el.textContent?.trim()),
      })`);
      throw new Error(`${err.message}; diag=${JSON.stringify(diag)}`);
    }
    await cdp.evaluate(`(() => {
      const row = Array.from(document.querySelectorAll(".tree-row")).find((el) => el.textContent?.includes("notes.md"));
      row?.click();
    })()`);

    await cdp.waitFor(
      `Boolean(document.querySelector(".tab-pill")?.textContent?.includes("notes.md") && document.querySelector(".cm-editor")?.textContent?.includes("Hello Waydroid"))`,
      "notes.md open in tab bar and CodeMirror",
      10000,
    );

    const tabCheck = await cdp.evaluate(`(() => {
      const pill = document.querySelector(".tab-pill");
      const r = pill?.getBoundingClientRect();
      return r ? { top: r.top, left: r.left, width: r.width, height: r.height } : null;
    })()`);
    assert(
      tabCheck && tabCheck.top >= 0 && tabCheck.width > 0,
      `Invalid tab rect: ${JSON.stringify(tabCheck)}`,
    );

    if (opts.screenshot) {
      fs.mkdirSync(path.dirname(opts.screenshot), { recursive: true });
      const raw = execFileSync("adb", ["-s", serial, "exec-out", "screencap", "-p"], {
        maxBuffer: 32 * 1024 * 1024,
      });
      const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const pngStart = raw.indexOf(pngMagic);
      if (pngStart === -1) {
        throw new Error("adb exec-out screencap -p did not emit a valid PNG header");
      }
      fs.writeFileSync(opts.screenshot, pngStart > 0 ? raw.subarray(pngStart) : raw);
      console.log(`Saved Waydroid screenshot to ${opts.screenshot}`);
    }

    // Cycle mode and verify CRLF zero-byte safety on disk
    await cdp.evaluate(`(() => {
      const rawBtn = Array.from(document.querySelectorAll('.mode-group button')).find((b) => b.textContent?.trim() === "Raw");
      if (rawBtn) { rawBtn.click(); return "raw"; }
      const cycleBtn = document.querySelector(".mode-cycle-btn");
      if (cycleBtn) { cycleBtn.click(); return "cycle"; }
      return null;
    })()`);
    await sleep(250);
    assert(
      fs.readFileSync(notePath, "utf8") === initialCrlf,
      "Mode toggle modified CRLF file on disk",
    );

    // Verify Android Back closes ConnectionDialog, then restore local-saf cleanly
    await cdp.evaluate('document.querySelector("button.status-btn.status-host")?.click()');
    await cdp.waitFor('Boolean(document.querySelector(".conn-box"))', "ConnectionDialog re-open");
    const backHandled = await cdp.evaluate("window.__inkshineAndroidHandleBack?.()");
    assert(backHandled === true, "Android Back handler returned true for open ConnectionDialog");
    await sleep(100);
    const dialogStillOpen = await cdp.evaluate('Boolean(document.querySelector(".conn-box"))');
    assert(!dialogStillOpen, "ConnectionDialog still open after Back");

    await cdp.evaluate('document.querySelector("button.status-btn.status-host")?.click()');
    await cdp.waitFor(
      'Boolean(document.querySelector(".conn-box"))',
      "ConnectionDialog restore SAF",
    );
    await cdp.evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll(".conn-box button")).find((b) => b.textContent?.includes("Use Local Storage"));
      btn?.click();
    })()`);
    await cdp.evaluate('document.querySelector(".conn-close")?.click()');

    console.log(
      "PASS Check 3: Remote Host open, tab bar bounds, mode switch CRLF safety, and Back handling",
    );

    const envSshPortRaw = process.env.INKSHINE_E2E_SSH_PORT;
    if (envSshPortRaw) {
      const sshPort = Number.parseInt(envSshPortRaw, 10);
      const sshUser = process.env.INKSHINE_E2E_SSH_USER || "inkshine-ssh";
      const sshPassword = process.env.INKSHINE_E2E_SSH_PASSWORD || "";
      const sshFingerprint = process.env.INKSHINE_E2E_SSH_FINGERPRINT || "";
      const sshWorkspace = process.env.INKSHINE_E2E_SSH_WORKSPACE || "";
      const sshConfigDir = process.env.INKSHINE_E2E_SSH_CONFIG_DIR || "";
      const sshDataDir = process.env.INKSHINE_E2E_SSH_DATA_DIR || "";
      const sshCacheDir = process.env.INKSHINE_E2E_SSH_CACHE_DIR || "";
      const sshNotePath = path.join(sshWorkspace, "ssh-note.md");
      const sshNoteInitial = fs.readFileSync(sshNotePath, "utf8");

      runAdb(serial, ["reverse", `tcp:${sshPort}`, `tcp:${sshPort}`]);
      sshReversePort = sshPort;

      await cdp.waitFor(
        'Boolean(!document.querySelector(".conn-box"))',
        "ConnectionDialog closed before SSH test",
      );
      await cdp.evaluate('document.querySelector("button.status-btn.status-host")?.click()');
      await cdp.waitFor(
        'Boolean(document.querySelector(".conn-box"))',
        "ConnectionDialog open for SSH",
      );

      await cdp.evaluate(`(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        const setVal = (el, val) => {
          setter.call(el, val);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        };
        setVal(document.querySelector('input[aria-label="SSH host"]'), ${JSON.stringify(`${sshUser}@127.0.0.1:${sshPort}`)});
        setVal(document.querySelector('input[aria-label="SSH password"]'), ${JSON.stringify(sshPassword)});
        setVal(document.querySelector('input[aria-label="Remote workspace path"]'), ${JSON.stringify(sshWorkspace)});
        const btn = Array.from(document.querySelectorAll(".conn-card button")).find((b) => b.textContent?.trim() === "Connect SSH");
        btn?.click();
      })()`);

      await cdp.waitFor(
        'Boolean(document.querySelector(".ssh-challenge"))',
        "SSH TOFU host-key challenge",
        20000,
      );
      const challengeFp = await cdp.evaluate(
        'document.querySelector(".ssh-fingerprint")?.textContent ?? ""',
      );
      assert(
        sshFingerprint && challengeFp.includes(sshFingerprint),
        `SSH TOFU fingerprint mismatch: got ${challengeFp}, expected ${sshFingerprint}`,
      );

      await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll(".ssh-challenge button")).find((b) => b.textContent?.includes("Trust"));
        btn?.click();
      })()`);

      // Opt-in gate defaults to false -> remote server must refuse until enabled
      await cdp.waitFor(
        'Boolean(document.querySelector(".conn-box")?.textContent?.includes("Remote Host Opt-In Required on Server"))',
        "Remote host opt-in disabled notice over SSH",
        20000,
      );

      const hostBundle = path.resolve(rootDir, "packages/host-server/dist/inkshine-host.cjs");
      execFileSync(
        process.execPath,
        [hostBundle, "--enable-remote", "--allow-root", sshWorkspace],
        {
          env: {
            ...process.env,
            INKSHINE_CONFIG_DIR: sshConfigDir,
            INKSHINE_DATA_DIR: sshDataDir,
            INKSHINE_CACHE_DIR: sshCacheDir,
          },
          stdio: "inherit",
        },
      );
      fs.chmodSync(path.join(sshConfigDir, "settings.json"), 0o644);

      await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll(".conn-box button")).find((b) => b.textContent?.includes("Retry Connect"));
        btn?.click();
      })()`);

      // Trusted host key in known_hosts -> no second TOFU prompt, connects and opens sshWorkspace
      await cdp.waitFor(
        'Boolean(!document.querySelector(".conn-box") && document.querySelector("button.status-host")?.textContent?.trim() === "SSH")',
        "SSH connected with persisted known_hosts and closed dialog",
        20000,
      );

      // Verify host allowed-folders confinement over SSH via Android native RPC bridge
      const callAndroidRpc = (method, params) =>
        cdp.evaluate(`new Promise((resolve, reject) => {
          const orig = window.__inkshineAndroidCallback;
          const reqId = "e2e-" + Math.random().toString(36).slice(2);
          window.__inkshineAndroidCallback = (id, isOk, payloadJson) => {
            if (id === reqId) {
              window.__inkshineAndroidCallback = orig;
              const parsed = payloadJson ? JSON.parse(payloadJson) : null;
              if (isOk) resolve(parsed);
              else reject(new Error(JSON.stringify(parsed)));
            } else {
              orig?.(id, isOk, payloadJson);
            }
          };
          window.__inkshineAndroidNative.invoke(
            reqId,
            ${JSON.stringify(method)},
            ${JSON.stringify(JSON.stringify(params))}
          );
        })`);

      const sshRootList = await callAndroidRpc("workspace.listSubdirectories", { dirPath: "" });
      assert(
        sshRootList?.ok === true &&
          Array.isArray(sshRootList.value?.entries) &&
          sshRootList.value.entries.length === 1 &&
          sshRootList.value.entries[0]?.path === fs.realpathSync(sshWorkspace),
        `SSH allowed-roots listing mismatch: ${JSON.stringify(sshRootList)}`,
      );
      const sshOutsideAttempt = await callAndroidRpc("workspaces.open", {
        folderPath: "/tmp",
        newWindow: false,
      });
      assert(
        sshOutsideAttempt?.ok === false && sshOutsideAttempt?.error?._tag === "PathEscapeError",
        `SSH client must be blocked from opening disallowed /tmp: ${JSON.stringify(sshOutsideAttempt)}`,
      );

      if (!(await cdp.evaluate('Boolean(document.querySelector(".sidebar"))'))) {
        await cdp.evaluate(
          "document.querySelector('button[aria-label=\"Toggle sidebar\"]')?.click()",
        );
      }
      await cdp.waitFor(
        'Boolean(Array.from(document.querySelectorAll(".tree-row")).find((el) => el.textContent?.includes("ssh-note.md")))',
        "ssh-note.md listed in sidebar via SSH tunnel",
        10000,
      );
      await cdp.evaluate(`(() => {
        const row = Array.from(document.querySelectorAll(".tree-row")).find((el) => el.textContent?.includes("ssh-note.md"));
        row?.click();
      })()`);
      await cdp.waitFor(
        'Boolean(document.querySelector(".cm-editor")?.textContent?.includes("Connected via built-in Kotlin SSH client."))',
        "ssh-note.md opened via SSH",
        10000,
      );
      assert(
        fs.readFileSync(sshNotePath, "utf8") === sshNoteInitial,
        "SSH read preserved CRLF bytes",
      );

      // Verify remote inkshine-host process is alive, then Disconnect triggers --exit-on-stdin-eof
      const findRemoteHostPids = () => {
        try {
          return execFileSync("pgrep", ["-u", sshUser, "-f", "inkshine-host.cjs"], {
            encoding: "utf8",
          })
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        } catch {
          return [];
        }
      };
      assert(findRemoteHostPids().length >= 1, "Remote inkshine-host process running via SSH");

      await cdp.evaluate('document.querySelector("button.status-btn.status-host")?.click()');
      await cdp.waitFor(
        'Boolean(document.querySelector(".conn-box"))',
        "ConnectionDialog open to disconnect SSH",
      );
      await cdp.waitFor(
        'Boolean(Array.from(document.querySelectorAll(".conn-card button")).find((b) => b.textContent?.includes("Up") && !b.disabled))',
        "Browse Host Folders Up button enabled at allowed root",
        10000,
      );
      await cdp.evaluate(`(() => {
        const upBtn = Array.from(document.querySelectorAll(".conn-card button")).find((b) => b.textContent?.includes("Up"));
        upBtn?.click();
      })()`);
      await cdp.waitFor(
        'Boolean(document.querySelector(".conn-card .card-desc.mono")?.textContent?.includes("Allowed Folders") && document.querySelectorAll(".folder-row").length === 1)',
        "Browse Host Folders navigated up to Allowed Folders list",
        10000,
      );
      await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll(".conn-card button")).find((b) => b.textContent?.trim() === "Disconnect");
        btn?.click();
      })()`);

      const eofDeadline = Date.now() + 8000;
      while (Date.now() < eofDeadline && findRemoteHostPids().length > 0) {
        await sleep(150);
      }
      assert(
        findRemoteHostPids().length === 0,
        "Disconnecting SSH closed stdin EOF and stopped remote inkshine-host",
      );

      await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll(".conn-box button")).find((b) => b.textContent?.includes("Use Local Storage"));
        btn?.click();
      })()`);
      await cdp.evaluate('document.querySelector(".conn-close")?.click()');

      console.log(
        "PASS Check 4: Built-in Kotlin SSH client, TOFU known_hosts, server opt-in gate, workspace open, and clean EOF disconnect",
      );
    }

    console.log("PASS: Android E2E suite (all checks passed)");
  } finally {
    cdp?.close();
    if (hostChild) {
      hostChild.kill("SIGTERM");
    }
    if (cdpPort !== null) {
      try {
        runAdb(serial, ["forward", "--remove", `tcp:${cdpPort}`]);
      } catch {
        // Ignore cleanup failure
      }
    }
    if (hostPort !== null) {
      try {
        runAdb(serial, ["reverse", "--remove", `tcp:${hostPort}`]);
      } catch {
        // Ignore cleanup failure
      }
    }
    if (sshReversePort !== null) {
      try {
        runAdb(serial, ["reverse", "--remove", `tcp:${sshReversePort}`]);
      } catch {
        // Ignore cleanup failure
      }
    }
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
