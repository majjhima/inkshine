import { execFileSync, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const uiDistDir = path.join(repoRoot, "packages", "ui", "dist");
const hostBundle = path.join(repoRoot, "packages", "host-server", "dist", "inkshine-host.cjs");

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".json": "application/json; charset=utf-8",
};

function assert(cond, message) {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function findBrowserExecutable() {
  const candidates = [
    process.env.INKSHINE_CHROMIUM_BIN,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return chromium.executablePath();
}

async function startHostServer(tmpBase, wsDir, token) {
  const env = {
    ...process.env,
    INKSHINE_CONFIG_DIR: path.join(tmpBase, "config"),
    INKSHINE_DATA_DIR: path.join(tmpBase, "data"),
    INKSHINE_CACHE_DIR: path.join(tmpBase, "cache"),
  };
  const child = spawn(
    process.execPath,
    [
      hostBundle,
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--token",
      token,
      "--workspace",
      wsDir,
      "--print-ready",
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );

  const ready = await new Promise((resolve, reject) => {
    let stdoutBuf = "";
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`host-server startup timeout. stderr=${stderrBuf}`));
    }, 8000);
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const nl = stdoutBuf.indexOf("\n");
      if (nl >= 0) {
        clearTimeout(timer);
        resolve(JSON.parse(stdoutBuf.slice(0, nl)));
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`host-server exited early (${code}): ${stderrBuf}`));
    });
  });

  return { child, url: ready.url };
}

async function verifyCompiledHostCliOptInAndStdin(tmpBase, wsDir) {
  const cliEnv = {
    ...process.env,
    INKSHINE_CONFIG_DIR: path.join(tmpBase, "optin-config"),
    INKSHINE_DATA_DIR: path.join(tmpBase, "optin-data"),
    INKSHINE_CACHE_DIR: path.join(tmpBase, "optin-cache"),
  };

  // Default disabled state -> must refuse with exit code 78
  let refusedCode = 0;
  let refusedStderr = "";
  try {
    execFileSync(process.execPath, [hostBundle, "--require-opt-in"], {
      env: cliEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    refusedCode = error.status ?? -1;
    refusedStderr = String(error.stderr ?? "");
  }
  assert(
    refusedCode === 78,
    `compiled inkshine-host --require-opt-in refused with 78 (got ${refusedCode})`,
  );
  assert(
    refusedStderr.includes("INKSHINE_REMOTE_HOST_DISABLED"),
    "compiled inkshine-host emitted opt-in marker",
  );

  // Enable via CLI with an explicit allowed root
  execFileSync(process.execPath, [hostBundle, "--enable-remote", "--allow-root", wsDir], {
    env: cliEnv,
  });

  // Launch with --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready
  const sshToken = crypto.randomBytes(32).toString("hex");
  const child = spawn(
    process.execPath,
    [
      hostBundle,
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--token-stdin",
      "--exit-on-stdin-eof",
      "--require-opt-in",
      "--workspace",
      wsDir,
      "--print-ready",
    ],
    { env: cliEnv, stdio: ["pipe", "pipe", "pipe"] },
  );
  child.stdin.write(`${sshToken}\n`);

  const ready = await new Promise((resolve, reject) => {
    let out = "";
    let errBuf = "";
    const timer = setTimeout(() => reject(new Error(`timeout starting ssh host: ${errBuf}`)), 8000);
    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
      const nl = out.indexOf("\n");
      if (nl >= 0) {
        clearTimeout(timer);
        resolve(JSON.parse(out.slice(0, nl)));
      }
    });
    child.stderr.on("data", (d) => {
      errBuf += d.toString("utf8");
    });
  });
  assert(ready.port > 0, "compiled inkshine-host printed ephemeral port");

  const rpcCall = async (method, params) => {
    const res = await fetch(`${ready.url}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${sshToken}`,
      },
      body: JSON.stringify({ method, params }),
    });
    assert(res.status === 200, `compiled inkshine-host RPC ${method} returned HTTP 200`);
    return (await res.json()).result;
  };

  await rpcCall("workspace.getRoot", {});
  const allowedListing = await rpcCall("workspace.listSubdirectories", { dirPath: "" });
  assert(
    allowedListing?.ok &&
      Array.isArray(allowedListing.value?.entries) &&
      allowedListing.value.entries.length === 1 &&
      allowedListing.value.entries[0]?.path === fs.realpathSync(wsDir),
    `compiled inkshine-host virtual root lists only allowed root (got ${JSON.stringify(allowedListing)})`,
  );

  const outsideOpen = await rpcCall("workspaces.open", { folderPath: os.tmpdir() });
  assert(
    outsideOpen?.ok === false && outsideOpen?.error?._tag === "PathEscapeError",
    `compiled inkshine-host rejected outside workspace ${os.tmpdir()} (got ${JSON.stringify(outsideOpen)})`,
  );

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  child.stdin.end();
  const exitCode = await exitPromise;
  assert(exitCode === 0, `compiled inkshine-host exited 0 cleanly on stdin EOF (got ${exitCode})`);
}

async function startUiStaticServer(hostUrl, token) {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/inkshine-asset/") {
      const upstream = new URL(`${hostUrl}/api/asset`);
      upstream.search = reqUrl.search;
      const proxyRes = await fetch(upstream, {
        headers: { authorization: `Bearer ${token}` },
      });
      const buf = Buffer.from(await proxyRes.arrayBuffer());
      res.writeHead(proxyRes.status, {
        "content-type": proxyRes.headers.get("content-type") ?? "application/octet-stream",
      });
      res.end(buf);
      return;
    }

    const rel = reqUrl.pathname === "/" ? "index.html" : reqUrl.pathname.replace(/^\/+/, "");
    const abs = path.resolve(uiDistDir, rel);
    if (!abs.startsWith(uiDistDir + path.sep) && abs !== path.join(uiDistDir, "index.html")) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    try {
      const data = await fs.promises.readFile(abs);
      const ext = path.extname(abs).toLowerCase();
      res.writeHead(200, { "content-type": MIME_MAP[ext] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

async function main() {
  assert(fs.existsSync(path.join(uiDistDir, "index.html")), "packages/ui/dist must be built first");
  assert(
    fs.existsSync(hostBundle),
    "packages/host-server/dist/inkshine-host.cjs must be built first",
  );

  const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "inkshine-mobile-e2e-")));
  const wsDir = path.join(tmpBase, "workspace");
  fs.mkdirSync(path.join(wsDir, "notes"), { recursive: true });
  const readmePath = path.join(wsDir, "README.md");
  const notePath = path.join(wsDir, "notes", "guide.md");
  const initialCrlf = "# Mobile Inkshine\r\n\r\nLine two\r\n\r\n![pixel](pixel.png)\r\n";
  fs.writeFileSync(readmePath, initialCrlf, "utf8");
  fs.writeFileSync(notePath, "# Guide\n\nSecond note.\n", "utf8");
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  fs.writeFileSync(path.join(wsDir, "pixel.png"), Buffer.from(pngBase64, "base64"));

  // Init git repo and modify README slightly after commit so Changes panel has a diff
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Inkshine Test",
    GIT_AUTHOR_EMAIL: "test@inkshine.local",
    GIT_COMMITTER_NAME: "Inkshine Test",
    GIT_COMMITTER_EMAIL: "test@inkshine.local",
  };
  execFileSync("git", ["init"], { cwd: wsDir, env: gitEnv });
  execFileSync("git", ["add", "."], { cwd: wsDir, env: gitEnv });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: wsDir, env: gitEnv });
  const modifiedCrlf = "# Mobile Inkshine\r\n\r\nLine two edited\r\n\r\n![pixel](pixel.png)\r\n";
  fs.writeFileSync(readmePath, modifiedCrlf, "utf8");

  // Save mobile default sidebarVisible: false so initial view shows editor directly
  fs.mkdirSync(path.join(tmpBase, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpBase, "config", "settings.json"),
    JSON.stringify({
      schemaVersion: 1,
      defaultMode: "wysiwyg",
      vimEnabled: false,
      autosave: false,
      autosaveDelayMs: 1200,
      theme: "dark",
      fontSizePx: 15,
      sidebarVisible: false,
      sidebarWidthPx: 250,
      wordWrap: true,
      backlinksEnabled: false,
    }),
  );

  await verifyCompiledHostCliOptInAndStdin(tmpBase, wsDir);

  const token = crypto.randomBytes(32).toString("hex");
  const host = await startHostServer(tmpBase, wsDir, token);
  const uiServer = await startUiStaticServer(host.url, token);

  let browser;
  try {
    const execPath = findBrowserExecutable();
    browser = await chromium.launch({
      executablePath: execPath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();

    const errors = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });

    let mockConnState = {
      mode: "termux",
      status: "connected",
      serverUrl: host.url,
      termuxInstalled: true,
      termuxPermissionGranted: true,
    };
    const mockSshKeys = [
      {
        id: "key-1",
        name: "id_ed25519",
        keyType: "ed25519",
        encrypted: false,
        fingerprint: "SHA256:mockKeyFingerprint",
        createdAt: 1700000000000,
      },
    ];
    let mockSshProfiles = [];
    const mockExpectedHostFp = "SHA256:mockServerHostKeyFingerprint123";

    await page.exposeFunction("__inkshineNodeRpc", async (method, paramsJson) => {
      const params = JSON.parse(paramsJson || "{}");
      if (method === "connection.getState") {
        return mockConnState;
      }
      if (method === "connection.getTermuxSetupCommand") {
        return "pkg install -y nodejs git ripgrep";
      }
      if (method === "connection.useLocalSaf") {
        mockConnState = { ...mockConnState, mode: "local-saf", status: "connected" };
        return { ok: true, value: mockConnState };
      }
      if (method === "connection.connectTermux" || method === "connection.connectRemote") {
        mockConnState = {
          mode: "termux",
          status: "connected",
          serverUrl: host.url,
          termuxInstalled: true,
          termuxPermissionGranted: true,
        };
        return { ok: true, value: mockConnState };
      }
      if (method === "connection.listSshProfiles") {
        return { ok: true, value: mockSshProfiles };
      }
      if (method === "connection.listSshKeys") {
        return { ok: true, value: mockSshKeys };
      }
      if (method === "connection.saveSshProfile") {
        const p = { ...(params.profile || {}), id: params.profile?.id || "prof-1" };
        mockSshProfiles = [p, ...mockSshProfiles.filter((x) => x.id !== p.id)];
        return { ok: true, value: p };
      }
      if (method === "connection.deleteSshProfile") {
        mockSshProfiles = mockSshProfiles.filter((x) => x.id !== params.profileId);
        return { ok: true, value: null };
      }
      if (method === "connection.connectSsh") {
        const req = params.request || {};
        if (req.trustFingerprint !== mockExpectedHostFp) {
          return {
            ok: true,
            value: {
              state: mockConnState,
              connected: false,
              hostKeyChallenge: {
                host: req.host || "dev.local",
                port: req.port || 22,
                keyType: "ssh-ed25519",
                fingerprint: mockExpectedHostFp,
                mismatch: false,
              },
            },
          };
        }
        mockConnState = {
          mode: "ssh",
          status: "connected",
          sshTarget: `${req.username || "alice"}@${req.host || "dev.local"}:${req.port || 22}`,
          termuxInstalled: true,
          termuxPermissionGranted: true,
        };
        if (req.saveProfile !== false) {
          mockSshProfiles = [
            {
              id: "prof-1",
              name: req.name || req.host || "dev.local",
              host: req.host || "dev.local",
              port: req.port || 22,
              username: req.username || "alice",
              keyId: req.keyId,
              workspace: req.workspace,
              remotePlatform: "auto",
            },
          ];
        }
        await page.evaluate((state) => {
          window.__inkshineAndroidEvent?.("connection-state", JSON.stringify(state));
        }, mockConnState);
        return {
          ok: true,
          value: { state: mockConnState, connected: true, profileId: "prof-1" },
        };
      }
      if (method === "connection.disconnectSsh") {
        mockConnState = { ...mockConnState, mode: "ssh", status: "disconnected" };
        return { ok: true, value: mockConnState };
      }
      if (
        method === "window.flushed" ||
        method === "window.close" ||
        method === "window.openExternalUrl"
      ) {
        return null;
      }
      if (method === "window.openFolderDialog" || method === "window.openFileDialog") {
        return null;
      }
      const res = await fetch(`${host.url}/api/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ method, params }),
      });
      const json = await res.json();
      return json.result;
    });

    await page.addInitScript(
      ({ initialRoot, initialFile }) => {
        window.__inkshineAndroidNative = {
          getInitialContextJson() {
            return JSON.stringify({
              windowKey: "ws-mobile-test",
              workspaceRoot: initialRoot,
              initialFiles: [initialFile],
              safeAreaInsets: { top: 24, bottom: 16, left: 0, right: 0 },
            });
          },
          invoke(requestId, method, paramsJson) {
            window
              .__inkshineNodeRpc(method, paramsJson)
              .then((result) => {
                window.__inkshineAndroidCallback?.(requestId, true, JSON.stringify(result));
              })
              .catch((err) => {
                window.__inkshineAndroidCallback?.(requestId, false, JSON.stringify(String(err)));
              });
          },
        };
      },
      { initialRoot: wsDir, initialFile: readmePath },
    );

    await page.goto(uiServer.url, { waitUntil: "networkidle" });
    await page.waitForSelector(".cm-editor", { timeout: 10000 });

    // 1. Verify compact layout hides desktop WRAP/VIM/nav/window controls and renders mobile toolbar
    assert((await page.locator(".nav-group").count()) === 0, "nav-group hidden on compact");
    assert((await page.locator(".win-controls").count()) === 0, "win-controls hidden on compact");
    assert((await page.locator(".mobile-toolbar").count()) === 1, "mobile toolbar mounted");
    assert(
      (await page.locator("button.mode-cycle-btn").textContent())?.trim() === "Live",
      "compact topbar shows mode cycle button",
    );

    // 2. Verify zero-byte CRLF preservation across Live -> Raw -> Read -> Live
    await page.click("button.mode-cycle-btn"); // Raw
    assert(
      (await page.locator("button.mode-cycle-btn").textContent())?.trim() === "Raw",
      "switched to Raw",
    );
    await page.click("button.mode-cycle-btn"); // Read
    assert(
      (await page.locator("button.mode-cycle-btn").textContent())?.trim() === "Read",
      "switched to Read",
    );
    await page.click("button.mode-cycle-btn"); // Live
    assert(
      (await page.locator("button.mode-cycle-btn").textContent())?.trim() === "Live",
      "back to Live",
    );
    assert(
      fs.readFileSync(readmePath, "utf8") === modifiedCrlf,
      "mode cycling caused zero-byte mutation on CRLF file",
    );

    // 3. Open sidebar drawer, verify overlay + touch actions, open second file, verify drawer auto-closes
    await page.click('button[aria-label="Toggle sidebar"]');
    await page.waitForSelector(".sidebar.drawer", { timeout: 5000 });
    await page.waitForSelector(".sidebar-backdrop", { timeout: 5000 });

    // Expand 'notes' dir and reveal touch actions on guide.md via '⋯' without hover
    await page.locator(".tree-row", { hasText: "notes" }).click();
    await page.waitForSelector('button[aria-label="Actions for guide.md"]', { timeout: 5000 });
    await page.click('button[aria-label="Actions for guide.md"]');
    await page.waitForSelector('button[aria-label="Rename guide.md"]', { timeout: 5000 });
    assert(
      await page.locator('button[aria-label="Rename guide.md"]').isVisible(),
      "touch action button visible after tapping ⋯",
    );

    // Tap guide.md -> opens tab and auto-closes drawer
    await page.locator(".tree-row", { hasText: "guide.md" }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".sidebar.drawer").length === 0,
      undefined,
      { timeout: 5000 },
    );
    assert(
      (await page.locator(".tab-pill.active").textContent())?.includes("guide.md"),
      "guide.md became active tab",
    );

    // 4. Mobile toolbar Markdown insertion & save
    await page.locator(".cm-content").click();
    await page.click('.mobile-toolbar button[data-action="md-bold"]');
    await page.waitForSelector(".tab-pill.active .dirty-dot", { timeout: 5000 });
    await page.click('.mobile-toolbar button[data-action="save"]');
    await page.waitForFunction(
      () => !document.querySelector(".tab-pill.active .dirty-dot"),
      undefined,
      { timeout: 5000 },
    );
    assert(fs.readFileSync(notePath, "utf8").includes("****"), "bold markers saved to disk");

    // 5. Enable Vim via Command Palette and verify toolbar Esc exits Insert mode
    await page.click('button[aria-label="Command palette"]');
    await page.waitForSelector(".palette-input", { timeout: 5000 });
    await page.fill(".palette-input", "Enable Vim Mode");
    await page.locator(".palette-item", { hasText: "Enable Vim Mode" }).click();
    await page.waitForSelector('.mobile-toolbar button[data-action="vim-esc"]', { timeout: 5000 });

    await page.locator(".cm-content").click();
    await page.keyboard.type("ihello");
    await page.click('.mobile-toolbar button[data-action="vim-esc"]');
    await page.keyboard.type("j");
    // Wait a tick and verify 'j' did not get inserted into doc (meaning Esc exited Insert mode!)
    await page.waitForTimeout(100);
    await page.click('.mobile-toolbar button[data-action="save"]');
    await page.waitForTimeout(150);
    const afterVim = fs.readFileSync(notePath, "utf8");
    assert(
      afterVim.includes("hello") && !afterVim.includes("helloj"),
      `Vim Esc exited insert mode (got: ${afterVim})`,
    );

    // 6. Test Changes panel + DiffViewer in compact unified layout + back button cascade
    await page.click('button[aria-label="Toggle sidebar"]');
    await page.waitForSelector(".sidebar.drawer", { timeout: 5000 });
    await page.locator(".sidebar-tabs button", { hasText: "Changes" }).click();
    await page.waitForSelector(".change-row", { timeout: 5000 });
    await page.locator(".change-row", { hasText: "README.md" }).click();
    await page.waitForSelector(".diff-viewer", { timeout: 5000 });
    assert((await page.locator(".diff-mode").count()) === 0, "split toggle hidden on compact diff");
    assert(
      (await page.locator(".sidebar.drawer").count()) === 0,
      "drawer auto-closed when opening diff",
    );

    // Open ConnectionDialog from statusbar host badge and test Back button cascade
    await page.click(".status-host");
    await page.waitForSelector(".conn-box", { timeout: 5000 });
    await page.waitForSelector(".folder-row", { timeout: 5000 }); // folder browser loaded notes/

    assert(
      (await page.evaluate(() => window.__inkshineAndroidHandleBack())) === true,
      "Back closes ConnectionDialog",
    );
    assert((await page.locator(".conn-box").count()) === 0, "ConnectionDialog closed");

    assert(
      (await page.evaluate(() => window.__inkshineAndroidHandleBack())) === true,
      "Back closes DiffViewer",
    );
    assert((await page.locator(".diff-viewer").count()) === 0, "DiffViewer closed");

    // Back navigates history from guide.md back to README.md, then returns false when exhausted
    assert(
      (await page.evaluate(() => window.__inkshineAndroidHandleBack())) === true,
      "Back steps navHistory",
    );
    await page.waitForFunction(
      () => document.querySelector(".tab-pill.active")?.textContent?.includes("README.md"),
      undefined,
      { timeout: 5000 },
    );
    assert(
      (await page.evaluate(() => window.__inkshineAndroidHandleBack())) === false,
      "Back returns false when stack empty",
    );

    // 7. WorkspaceSelector hides "New window"
    await page.click('button[aria-label="Command palette"]');
    await page.fill(".palette-input", "Switch or Open Folder");
    await page.locator(".palette-item", { hasText: "Switch or Open Folder" }).click();
    await page.waitForSelector(".ws-row", { timeout: 5000 });
    assert(
      (await page.locator(".ws-actions button", { hasText: "New window" }).count()) === 0,
      "New window hidden when supportsMultipleWindows=false",
    );
    await page.keyboard.press("Escape");

    // 8. Verify non-compact tablet/freeform viewport respects --ink-safe-top on topbar
    await page.setViewportSize({ width: 921, height: 982 });
    await page.waitForFunction(
      () => !document.querySelector(".app-root")?.classList.contains("compact"),
      undefined,
      { timeout: 5000 },
    );
    await page.evaluate(() => {
      window.__inkshineAndroidEvent?.(
        "safe-area-insets",
        JSON.stringify({
          top: 42,
          bottom: 0,
          left: 0,
          right: 0,
        }),
      );
    });
    const nonCompactTopbar = await page.evaluate(() => {
      const topbar = document.querySelector(".topbar");
      const btn = document.querySelector('.topbar button[aria-label="Toggle sidebar"]');
      if (!topbar || !btn) return null;
      const topbarRect = topbar.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      return {
        topbarHeight: Math.round(topbarRect.height),
        btnTop: btnRect.top,
      };
    });
    assert(nonCompactTopbar !== null, "non-compact topbar elements exist");
    assert(
      nonCompactTopbar.topbarHeight === 86,
      `non-compact topbar height includes 42px safe top (got ${nonCompactTopbar.topbarHeight})`,
    );
    assert(
      nonCompactTopbar.btnTop >= 42,
      `non-compact topbar button clears 42px safe top (got ${nonCompactTopbar.btnTop})`,
    );

    // 9. Verify built-in SSH Host card, TOFU host key prompt, Trust & Connect, and SSH status badge
    await page.click(".status-host");
    await page.waitForSelector(".conn-box", { timeout: 5000 });
    await page.fill('input[aria-label="SSH host"]', "alice@dev.local");
    await page.selectOption('select[aria-label="SSH private key"]', "key-1");
    await page.locator(".conn-card button", { hasText: "Connect SSH" }).click();
    await page.waitForSelector(".ssh-challenge", { timeout: 5000 });
    assert(
      (await page.locator(".ssh-fingerprint").textContent())?.includes(mockExpectedHostFp),
      "TOFU challenge shows server host key SHA256 fingerprint",
    );
    await page.locator(".ssh-challenge button", { hasText: "Trust & Connect" }).click();
    await page.waitForSelector(".ssh-profile-row", { timeout: 5000 });
    assert(
      (await page.locator(".status-host").textContent())?.trim() === "SSH",
      "statusbar host badge updated to SSH",
    );
    await page.click(".conn-close");

    assert(errors.length === 0, `Unexpected browser errors:\n${errors.join("\n")}`);
    console.log("PASS: mobile web, SSH dialog & compiled host opt-in E2E suite (9 checks)");
  } finally {
    await browser?.close();
    uiServer.server.close();
    host.child.kill("SIGTERM");
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
