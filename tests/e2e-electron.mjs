// Drives the real Electron app (built packages/shell/dist + packages/ui/dist) against a temp workspace.
// Run `pnpm build` first. All config/state/socket/theme paths point into a temp dir.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { _electron } from "playwright-core";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mainBundle = path.join(repoRoot, "packages", "shell", "dist", "main.cjs");

// Same candidates as packages/shell/bin/inkshine.mjs, plus isolated packaging Electron when present
const electronBin = [
  process.env.INKSHINE_ELECTRON_BIN,
  path.join(repoRoot, "node_modules", "electron", "dist", "electron"),
  path.join(repoRoot, "node_modules", ".bin", "electron"),
  path.join(repoRoot, "packaging", "node_modules", "electron", "dist", "electron"),
  path.join(repoRoot, "packaging", "node_modules", ".bin", "electron"),
  "/usr/bin/electron",
  "/usr/bin/electron45",
  "/usr/bin/electron44",
  "/usr/bin/electron43",
].find((bin) => bin && fs.existsSync(bin));

function launchArgs(cwd, targets) {
  return [
    mainBundle,
    ...(process.env.INKSHINE_E2E_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
    ...(process.env.INKSHINE_E2E_DISABLE_GPU === "1" ? ["--disable-gpu"] : []),
    `--inkshine-cwd=${cwd}`,
    `--inkshine-targets=${JSON.stringify(targets)}`,
  ];
}

const SAMPLE_MD = [
  "# Sample",
  "",
  "Paragraph before table with inline math $E = mc^2$.",
  "",
  "$$",
  "a^2 + b^2 = c^2",
  "$$",
  "",
  "| Tool | Link |",
  "| :--- | :--- |",
  "| **[VS Code](https://code.visualstudio.com/) / [`atomic`](https://github.com/kenforthewin/atomic)** | [CodeMirror](https://codemirror.net/) |",
  "| Svelte | [Svelte](https://svelte.dev/) |",
  "",
  "```typescript",
  "export const ok = true;",
  "```",
  "",
].join("\n");

const LARGE_MD = `${"# Large Plan\n\n| A | B |\n| :--- | :--- |\n| [Link](https://codemirror.net) | row |\n| two | row |\n\nSome paragraph text.\n\n".repeat(60)}`;

// Omarchy theme fixture so the accent color is known: #7daea3 -> rgb(125, 174, 163)
const COLORS_TOML = 'background = "#282828"\nforeground = "#d4be98"\naccent = "#7daea3"\n';

// Drop dev-server and ELECTRON_RUN_AS_NODE overrides so the real Electron app runs against ui/dist
const {
  INKSHINE_DEV_URL: _devUrl,
  ELECTRON_RUN_AS_NODE: _runAsNode,
  ...inheritedEnv
} = process.env;

// autosave false keeps the main run's dirty-dot checks deterministic; true is the shipped default
function makeSandbox({ autosave = false } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "inkshine-e2e-")));
  const ws = path.join(tmp, "ws");
  fs.mkdirSync(path.join(ws, "plans"), { recursive: true });
  fs.writeFileSync(path.join(ws, "sample.md"), SAMPLE_MD);
  fs.writeFileSync(path.join(ws, "plans", "large.md"), LARGE_MD);
  const themeDir = path.join(tmp, "home", ".config", "omarchy", "current", "theme");
  fs.mkdirSync(themeDir, { recursive: true });
  fs.writeFileSync(path.join(themeDir, "colors.toml"), COLORS_TOML);
  // Known workspaces: one real folder and one missing, both older than the launch folder `ws`
  const other = path.join(tmp, "aaa-other");
  const missing = path.join(tmp, "zeta-missing");
  fs.mkdirSync(other);
  fs.mkdirSync(path.join(tmp, "data"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "data", "known-workspaces.json"),
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [
        { path: missing, lastOpenedAt: 1000 },
        { path: other, lastOpenedAt: 2000 },
      ],
    }),
  );
  fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config", "settings.json"),
    JSON.stringify({
      schemaVersion: 1,
      defaultMode: "wysiwyg",
      vimEnabled: false,
      autosave,
      autosaveDelayMs: 1200,
      theme: "omarchy",
      fontSizePx: 15,
      sidebarVisible: true,
      sidebarWidthPx: 260,
    }),
  );
  const env = {
    ...inheritedEnv,
    HOME: path.join(tmp, "home"),
    XDG_CONFIG_HOME: path.join(tmp, "xdg-config"),
    XDG_DATA_HOME: path.join(tmp, "xdg-data"),
    XDG_STATE_HOME: path.join(tmp, "xdg-state"),
    XDG_CACHE_HOME: path.join(tmp, "xdg-cache"),
    INKSHINE_CONFIG_DIR: path.join(tmp, "config"),
    INKSHINE_DATA_DIR: path.join(tmp, "data"),
    INKSHINE_CACHE_DIR: path.join(tmp, "cache"),
    INKSHINE_SOCKET_PATH: path.join(tmp, "control.sock"),
  };
  return { tmp, ws, other, missing, env };
}

// Launches with no targets (a bare `is`) and reports what the first window shows.
async function bareLaunch(env, cwd) {
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(cwd, []),
    cwd,
    env,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector(".app-shell, main", { timeout: 5000 });
    const selector = page.locator('[role="dialog"][aria-label="Workspaces"]');
    const selectorShown = await selector.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    );
    const rootLabel =
      (await page
        .locator(".sidebar-root-label")
        .textContent()
        .catch(() => "")) ?? "";
    return { selectorShown, rootLabel, windows: app.windows().length };
  } finally {
    await app.close();
  }
}

// Types into sample.md and closes the app at once. With autosave the edit must reach the file;
// without it, the edit must be in hot-exit.json. Either way nothing typed is lost.
async function closeKeepsEdits(autosave) {
  const box = makeSandbox({ autosave });
  const sample = path.join(box.ws, "sample.md");
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [sample]),
    cwd: box.ws,
    env: box.env,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector(".cm-content");
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("CLOSEDIRTY");
    await page.waitForFunction(() => document.querySelectorAll(".dirty-dot").length === 1);
    await app.close();
    const onDisk = fs.readFileSync(sample, "utf8").endsWith("CLOSEDIRTY\n");
    const hotExit = JSON.parse(
      fs.readFileSync(path.join(box.tmp, "data", "hot-exit.json"), "utf8"),
    );
    const inHotExit = hotExit.windows.some((w) =>
      w.tabs.some((t) => t.dirtyContent?.endsWith("CLOSEDIRTY")),
    );
    return autosave ? onDisk && !inHotExit : !onDisk && inHotExit;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

// CRLF file: edit + Enter + save keeps every line ending CRLF.
// Background tab: after a disk change reloads it, typing there still marks it dirty and autosaves.
async function lineEndingsAndBackgroundTab() {
  const box = makeSandbox({ autosave: true });
  const win = path.join(box.ws, "win.md");
  const bg = path.join(box.ws, "bg.md");
  fs.writeFileSync(win, "a\r\nb\r\n");
  fs.writeFileSync(bg, "one\n");
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [bg, win]),
    cwd: box.ws,
    env: box.env,
  });
  const waitDisk = async (pred) => {
    for (let i = 0; i < 100; i += 1) {
      if (pred()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    const pill = (name) => page.locator(`.tab-pill:has-text("${name}")`);
    await pill("bg.md").waitFor();
    await pill("win.md").click();
    await page.locator(".tab-pill.active", { hasText: "win.md" }).waitFor();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("Z");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Y");
    await page.keyboard.press("Control+s");
    const crlfKept = await waitDisk(() => fs.readFileSync(win, "utf8") === "a\r\nb\r\nZ\r\nY\r\n");

    // bg.md is in the background; change it on disk, wait for the reload, then edit it
    fs.writeFileSync(bg, "two\n");
    await page.waitForFunction(() =>
      document.querySelector(".status-notice")?.textContent?.includes("Reloaded bg.md"),
    );
    await pill("bg.md").click();
    await page.locator(".tab-pill.active", { hasText: "bg.md" }).waitFor();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("Q");
    const bgDirty = await page
      .waitForFunction(() => document.querySelector(".tab-pill.active .dirty-dot") !== null)
      .then(
        () => true,
        () => false,
      );
    const bgAutosaved = await waitDisk(() => fs.readFileSync(bg, "utf8") === "two\nQ\n");
    return {
      crlfKept,
      bgDirty,
      bgAutosaved,
      winOnDisk: JSON.stringify(fs.readFileSync(win, "utf8")),
    };
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

// M2: wikilink styling, Ctrl+click open, backlinks panel, create-on-click, [[ autocomplete.
async function wikilinksFlow(screenshotPath) {
  const box = makeSandbox({ autosave: false });
  const a = path.join(box.ws, "a.md");
  fs.writeFileSync(
    a,
    [
      "# A",
      "",
      "Go to [[b]] or [[Missing Note]] or [See B](b.md) or [Jump Details](#details-section).",
      "",
      "Formatted link: [`@replit/codemirror-vim`](https://github.com/replit/codemirror-vim) and [**Bold B**](b.md).",
      "",
      "- item",
      "",
      "    **deep** nested",
      "",
      "Img ![[pic.svg]], bin [[blob.bin]], and [[nothere.png]].",
      "",
      ...Array.from({ length: 12 }, (_, i) => `Filler line ${i + 1}`),
      "",
      "## Details Section",
      "",
      "Section body with link to [B from details](b.md).",
      "",
      "end",
      "",
    ].join("\n"),
  );
  // Valid SVG image opens in ImageViewer; binary blob with NUL bytes is refused
  fs.writeFileSync(
    path.join(box.ws, "pic.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#61afef"/></svg>',
  );
  fs.writeFileSync(
    path.join(box.ws, "blob.bin"),
    Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 13]),
  );
  fs.writeFileSync(path.join(box.ws, "b.md"), "# B\n\nNo links here.\n");
  fs.mkdirSync(path.join(box.ws, "sub"));
  fs.writeFileSync(path.join(box.ws, "sub", "c.md"), "# C\n\nSee [[b|bee]] too.\n");
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [a]),
    cwd: box.ws,
    env: box.env,
  });
  const ok = (p) =>
    p.then(
      () => true,
      () => false,
    );
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    await page.waitForSelector(".cm-content");
    const link = (text) =>
      page.locator(".cm-content .ink-wikilink").filter({ hasText: new RegExp(`^${text}$`) });
    const styled = await ok(link("b").waitFor());
    const nestedListRenders = await ok(
      page
        .locator(".cm-content .ink-strong")
        .filter({ hasText: /^deep$/ })
        .waitFor(),
    );
    // Non-image binary file is refused as text
    await link("blob.bin").click({ modifiers: ["Control"] });
    const binaryRefused =
      (await ok(
        page.waitForFunction(() =>
          document.querySelector(".status-notice")?.textContent?.includes("not a text file"),
        ),
      )) && (await page.locator(".tab-pill", { hasText: "blob.bin" }).count()) === 0;
    // Image file opens in ImageViewer with fit-to-window default and working zoom controls
    await link("pic.svg").click({ modifiers: ["Control"] });
    const imageOpened = await ok(page.locator(".image-viewer img.fit-img").waitFor());
    await page.locator('.image-controls button[aria-label="Zoom in"]').click();
    const imageZoomed = await ok(
      page.waitForFunction(
        () => document.querySelector(".zoom-readout")?.textContent?.trim() === "125%",
      ),
    );
    await page.locator('.image-controls button:has-text("Fit")').click();
    const imageFitReset = await ok(
      page.waitForFunction(
        () => document.querySelector(".zoom-readout")?.textContent?.trim() === "Fit",
      ),
    );
    // SVG supports switching to Raw text view to edit XML and back to Preview
    await page.locator('.mode-group button:has-text("Raw")').click();
    const svgRawShown = await ok(
      page.waitForFunction(() =>
        document.querySelector(".cm-content")?.textContent?.includes("<svg"),
      ),
    );
    await page.locator('.mode-group button:has-text("Preview")').click();
    const svgBackToPreview = await ok(page.locator(".image-viewer img.fit-img").waitFor());
    await page.locator(".tab-pill", { hasText: "a.md" }).click();

    // Standard Markdown link [See B](b.md) opens on Ctrl+Click in Live mode
    // Formatted inline code & bold render inside link labels with marks hidden on inactive lines
    const formattedLinkLabelOk = await ok(
      page.waitForFunction(() => {
        const codeInLink = document.querySelector(
          '.cm-content .ink-link[data-href="https://github.com/replit/codemirror-vim"] .ink-inline-code, .cm-content .ink-link.ink-inline-code[data-href="https://github.com/replit/codemirror-vim"]',
        );
        const boldInLink = document.querySelector(
          '.cm-content .ink-link[data-href="b.md"] .ink-strong, .cm-content .ink-link.ink-strong[data-href="b.md"]',
        );
        return (
          codeInLink?.textContent === "@replit/codemirror-vim" &&
          boldInLink?.textContent === "Bold B"
        );
      }),
    );

    // Same-file section link -> cross-file link -> Back/Forward buttons & Alt+Arrow shortcuts
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+Home");
    await page
      .locator('.cm-content .ink-link[data-href="#details-section"]')
      .click({ modifiers: ["Control"] });
    const jumpedToSection = await ok(
      page.waitForFunction(
        () =>
          Number(/Ln (\d+)/.exec(document.querySelector(".statusbar")?.textContent ?? "")?.[1]) >=
          20,
      ),
    );
    await page
      .locator('.cm-content .ink-link[data-href="b.md"]', { hasText: "B from details" })
      .click({ modifiers: ["Control"] });
    const mdLinkCtrlClickOpens = await ok(
      page.locator(".tab-pill.active", { hasText: "b.md" }).waitFor(),
    );
    // Navigate back button returns to a.md at the Details section
    await page.locator('button[aria-label="Navigate back"]').click();
    const backToSection = await ok(
      page.waitForFunction(() => {
        const active = document.querySelector(".tab-pill.active")?.textContent ?? "";
        const ln = Number(
          /Ln (\d+)/.exec(document.querySelector(".statusbar")?.textContent ?? "")?.[1],
        );
        return active.includes("a.md") && ln >= 20;
      }),
    );
    // Alt+ArrowLeft returns to top of a.md
    await page.keyboard.press("Alt+ArrowLeft");
    const backToTop = await ok(
      page.waitForFunction(() => {
        const active = document.querySelector(".tab-pill.active")?.textContent ?? "";
        const ln = Number(
          /Ln (\d+)/.exec(document.querySelector(".statusbar")?.textContent ?? "")?.[1],
        );
        return active.includes("a.md") && ln <= 5;
      }),
    );
    // Navigate forward button steps forward to Details section, then Alt+ArrowRight to b.md
    await page.locator('button[aria-label="Navigate forward"]').click();
    const forwardToSection = await ok(
      page.waitForFunction(() => {
        const active = document.querySelector(".tab-pill.active")?.textContent ?? "";
        const ln = Number(
          /Ln (\d+)/.exec(document.querySelector(".statusbar")?.textContent ?? "")?.[1],
        );
        return active.includes("a.md") && ln >= 20;
      }),
    );
    await page.keyboard.press("Alt+ArrowRight");
    const forwardToB = await ok(page.locator(".tab-pill.active", { hasText: "b.md" }).waitFor());
    await page.locator(".tab-pill", { hasText: "a.md" }).click();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+Home");

    await link("nothere.png").click({ modifiers: ["Control"] });
    const missingMediaNotCreated = await ok(
      page.waitForFunction(() =>
        document.querySelector(".status-notice")?.textContent?.includes("nothere.png"),
      ),
    ).then((shown) => shown && !fs.existsSync(path.join(box.ws, "nothere.png.md")));
    const missingStyled = await ok(
      page
        .locator(".ink-wikilink-missing")
        .filter({ hasText: /^Missing Note$/ })
        .waitFor(),
    );

    await link("b").click({ modifiers: ["Control"] });
    const openedB = await ok(page.locator(".tab-pill.active", { hasText: "b.md" }).waitFor());
    // Backlinks are opt-in and off by default; enabling via Command Palette reveals them
    const backlinksOffByDefault =
      (await page.locator('section[aria-label="Backlinks"]').count()) === 0;
    await page.keyboard.press("Control+Shift+P");
    await page.locator(".palette-input").fill("Enable Backlinks");
    await page.keyboard.press("Enter");
    const panel = page.locator('section[aria-label="Backlinks"]');
    const backlinksListed = await ok(
      page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('section[aria-label="Backlinks"] .link-file')];
        const names = rows.map((r) => r.textContent).sort();
        return JSON.stringify(names) === JSON.stringify(["a.md", "sub/c.md"]);
      }),
    );
    if (screenshotPath) await page.screenshot({ path: screenshotPath });
    await panel.locator(".link-row", { hasText: "sub/c.md" }).click();
    const backlinkOpens = await ok(page.locator(".tab-pill.active", { hasText: "c.md" }).waitFor());

    await page.locator(".tab-pill", { hasText: "a.md" }).click();
    await link("Missing Note").click({ modifiers: ["Control"] });
    const createdOnDisk = await ok(
      page.locator(".tab-pill.active", { hasText: "Missing Note.md" }).waitFor(),
    ).then((tab) => tab && fs.existsSync(path.join(box.ws, "Missing Note.md")));
    await page.locator(".tab-pill", { hasText: "a.md" }).click();
    const nowResolved = await ok(
      page.waitForFunction(
        () =>
          ![...document.querySelectorAll(".ink-wikilink-missing")].some(
            (el) => el.textContent === "Missing Note",
          ),
      ),
    );

    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("[[c");
    const offered = await ok(
      page.locator(".cm-tooltip-autocomplete li", { hasText: "c" }).first().waitFor(),
    );
    await page.keyboard.press("Enter");
    const inserted = await ok(
      page.waitForFunction(() =>
        document.querySelector(".cm-content")?.textContent?.includes("[[c]]"),
      ),
    );
    // Alias shows when the cursor is elsewhere; Ctrl+Enter inside a link opens it
    await page.locator(".tab-pill", { hasText: "c.md" }).click();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+Home");
    const aliasShown = await ok(link("bee").waitFor());
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    for (let i = 0; i < 7; i += 1) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Control+Enter");
    const ctrlEnterOpens = await ok(
      page.locator(".tab-pill.active", { hasText: "b.md" }).waitFor(),
    );

    // Reading: styled, and a plain click opens. Raw: no link styling at all.
    await page.locator(".tab-pill", { hasText: "a.md" }).click();
    await page
      .locator(".mode-switch button, button", { hasText: /^Read$/ })
      .first()
      .click();
    const readingStyled = await ok(link("b").waitFor());
    await link("b").click();
    const readingClickOpens = await ok(
      page.locator(".tab-pill.active", { hasText: "b.md" }).waitFor(),
    );
    await page.locator(".tab-pill", { hasText: "a.md" }).click();
    await page.locator(".cm-content .ink-link", { hasText: "See B" }).click();
    const mdLinkReadingClickOpens = await ok(
      page.locator(".tab-pill.active", { hasText: "b.md" }).waitFor(),
    );
    await page.locator(".tab-pill", { hasText: "a.md" }).click();
    await page.locator("button", { hasText: /^Raw$/ }).first().click();
    const rawPlain = await ok(
      page.waitForFunction(
        () => document.querySelectorAll(".cm-content .ink-wikilink").length === 0,
      ),
    );
    return {
      nestedListRenders,
      binaryRefused,
      imageViewerOk: imageOpened && imageZoomed && imageFitReset,
      svgRawToggleOk: svgRawShown && svgBackToPreview,
      mdLinkClickOk: mdLinkCtrlClickOpens && mdLinkReadingClickOpens,
      formattedLinkLabelOk,
      navHistoryOk: jumpedToSection && backToSection && backToTop && forwardToSection && forwardToB,
      backlinksOffByDefault,
      missingMediaNotCreated,
      aliasShown,
      ctrlEnterOpens,
      readingStyled,
      readingClickOpens,
      rawPlain,
      styled,
      missingStyled,
      openedB,
      backlinksListed,
      backlinkOpens,
      createdOnDisk,
      nowResolved,
      offered,
      inserted,
    };
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

// M3: Changes tab (Ctrl+Shift+G), Unified/Split DiffViewer, inline review comments, and Copy Prompt.
async function m3GitDiffAndReviewFlow() {
  const box = makeSandbox({ autosave: false });
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Inkshine E2E",
    GIT_AUTHOR_EMAIL: "e2e@inkshine.local",
    GIT_COMMITTER_NAME: "Inkshine E2E",
    GIT_COMMITTER_EMAIL: "e2e@inkshine.local",
  };
  execFileSync("git", ["init"], { cwd: box.ws, env: gitEnv });
  execFileSync("git", ["add", "."], { cwd: box.ws, env: gitEnv });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: box.ws, env: gitEnv });
  fs.writeFileSync(path.join(box.ws, "sample.md"), `${SAMPLE_MD}\nAdded line for review.\n`);
  fs.writeFileSync(path.join(box.ws, "new-feature.ts"), "export const answer = 42;\n");

  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [box.ws]),
    cwd: box.ws,
    env: box.env,
  });
  const ok = (p) =>
    p.then(
      () => true,
      () => false,
    );
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    await page.waitForSelector(".sidebar");
    await page.keyboard.press("Control+Shift+G");
    const changesListed = await ok(
      page.waitForFunction(() => {
        const rows = [...document.querySelectorAll(".change-row .change-path")].map(
          (el) => el.textContent,
        );
        return rows.includes("sample.md") && rows.includes("new-feature.ts");
      }),
    );
    await page.locator('.change-row:has-text("sample.md")').click();
    const diffOpened = await ok(page.locator(".diff-viewer .diff-line.add").first().waitFor());
    const hunkNavVisible = (await page.locator(".hunk-nav button").count()) === 2;
    await page.locator('.hunk-nav button[aria-label="Next change hunk"]').click();
    await page.locator('.diff-mode button:has-text("Split")').click();
    const splitRendered = await ok(page.locator(".diff-table.split .split-row").first().waitFor());
    await page.locator('.hunk-nav button[aria-label="Next change hunk"]').click();
    await page.locator('.diff-mode button:has-text("Unified")').click();
    await page.locator(".diff-line.add").last().click();
    await page.locator(".comment-composer textarea").fill("Please add unit tests for this line.");
    await page.locator('.comment-composer button:has-text("Add Comment")').click();
    const commentInlineAndListed =
      (await ok(
        page.locator('.inline-comment:has-text("Please add unit tests for this line.")').waitFor(),
      )) &&
      (await ok(
        page.locator('.review-item:has-text("Please add unit tests for this line.")').waitFor(),
      ));
    await page.locator('button:has-text("Copy Prompt")').click();
    const promptCopied = await ok(
      page.waitForFunction(() =>
        document.querySelector(".status-notice")?.textContent?.includes("review prompt"),
      ),
    );
    await page.locator('button:has-text("Export File")').click();
    const reviewExported =
      (await ok(
        page.waitForFunction(() =>
          document.querySelector(".status-notice")?.textContent?.includes("Exported review"),
        ),
      )) &&
      fs
        .readdirSync(path.join(box.tmp, "data", "reviews"), { recursive: true })
        .some((f) => String(f).endsWith("latest-review.md"));
    // File-level comment from regular editor statusbar button
    await page.locator('.diff-actions button:has-text("Open File")').click();
    await page.locator('.statusbar button.status-btn:has-text("+ Comment")').click();
    await page.locator(".file-comment-bar textarea").fill("File-level check");
    await page.locator('.file-comment-bar button:has-text("Add Comment")').click();
    const fileLevelCommentAdded = await ok(
      page.locator('.review-item:has-text("File-level check")').waitFor(),
    );
    await page.locator('.review-item button:has-text("Resolve")').first().click();
    await page.waitForFunction(() => document.querySelectorAll(".review-item").length === 1);
    await page.locator('.review-item button:has-text("Resolve")').first().click();
    const commentResolved = await ok(
      page.waitForFunction(() => document.querySelectorAll(".review-item").length === 0),
    );
    return {
      changesListed,
      diffOpened,
      hunkNavVisible,
      splitRendered,
      commentInlineAndListed,
      promptCopied,
      reviewExported,
      fileLevelCommentAdded,
      commentResolved,
    };
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

function makePng(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height, 0);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const off = y * stride + 1 + x * 3;
      raw[off] = 125;
      raw[off + 1] = 174;
      raw[off + 2] = 163;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function atomicWriteFile(filePath, data) {
  const tmpFile = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}-${Date.now()}.swap`,
  );
  fs.writeFileSync(tmpFile, data);
  fs.renameSync(tmpFile, filePath);
}

// External reload E2E: in-place, atomic rename, modes, background, dirty conflict, delete+recreate,
// SVG preview, raster PNG, DiffViewer, deep focus fallback, and symlinked workspace root.
async function externalReloadFlow() {
  const box = makeSandbox({ autosave: false });
  const activeFile = path.join(box.ws, "active.md");
  const bgFile = path.join(box.ws, "bg.md");
  const svgFile = path.join(box.ws, "pic.svg");
  const pngFile = path.join(box.ws, "img.png");
  const gitdiffFile = path.join(box.ws, "gitdiff.md");
  const deepDir = path.join(
    box.ws,
    "d1",
    "d2",
    "d3",
    "d4",
    "d5",
    "d6",
    "d7",
    "d8",
    "d9",
    "d10",
    "d11",
    "d12",
  );
  fs.mkdirSync(deepDir, { recursive: true });
  const deepFile = path.join(deepDir, "deep.md");

  fs.writeFileSync(activeFile, "# Initial Active\n");
  fs.writeFileSync(bgFile, "# Initial Bg\n");
  fs.writeFileSync(
    svgFile,
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#61afef"/></svg>',
  );
  fs.writeFileSync(pngFile, makePng(1, 1));
  fs.writeFileSync(gitdiffFile, "# Git Diff File\nline one\n");
  fs.writeFileSync(deepFile, "# Deep Initial\n");

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Inkshine E2E",
    GIT_AUTHOR_EMAIL: "e2e@inkshine.local",
    GIT_COMMITTER_NAME: "Inkshine E2E",
    GIT_COMMITTER_EMAIL: "e2e@inkshine.local",
  };
  execFileSync("git", ["init"], { cwd: box.ws, env: gitEnv });
  execFileSync("git", ["add", "."], { cwd: box.ws, env: gitEnv });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: box.ws, env: gitEnv });
  fs.writeFileSync(gitdiffFile, "# Git Diff File\nline one\ninitial modified\n");

  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [bgFile, deepFile, activeFile]),
    cwd: box.ws,
    env: box.env,
  });

  const errors = [];
  const waitOk = (page, fn, arg) =>
    page.waitForFunction(fn, arg, { timeout: 5000 }).then(
      () => true,
      () => false,
    );

  let symlinkApp = null;
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });

    await page.locator(".tab-pill.active", { hasText: "active.md" }).waitFor();
    await page.waitForSelector(".cm-content");
    await new Promise((r) => setTimeout(r, 150));

    // 1. In-place edit on clean active tab (wysiwyg)
    fs.writeFileSync(activeFile, "# Inplace v1\n");
    const inplaceActiveOk = await waitOk(
      page,
      () =>
        document.querySelector(".cm-content")?.textContent?.includes("Inplace v1") &&
        document.querySelectorAll(".dirty-dot").length === 0,
    );

    // 2. Atomic rename-over-target across Live (wysiwyg), Raw, and Read (reading) modes
    atomicWriteFile(activeFile, "# Atomic Live\n");
    const atomicLiveOk = await waitOk(
      page,
      () =>
        document.querySelector(".cm-content")?.textContent?.includes("Atomic Live") &&
        document.querySelectorAll(".dirty-dot").length === 0,
    );

    await page.locator('.mode-group button:has-text("Raw")').click();
    await page.locator('.mode-group button.active:has-text("Raw")').waitFor();
    atomicWriteFile(activeFile, "# Atomic Raw\n");
    const atomicRawOk = await waitOk(
      page,
      () =>
        document.querySelector(".cm-content")?.textContent?.includes("Atomic Raw") &&
        document.querySelector(".mode-group button.active")?.textContent?.trim() === "Raw" &&
        document.querySelectorAll(".dirty-dot").length === 0,
    );

    await page.locator('.mode-group button:has-text("Read")').click();
    await page.locator('.mode-group button.active:has-text("Read")').waitFor();
    atomicWriteFile(activeFile, "# Atomic Read\n");
    const atomicReadOk = await waitOk(
      page,
      () =>
        document.querySelector(".cm-content")?.textContent?.includes("Atomic Read") &&
        document.querySelector(".mode-group button.active")?.textContent?.trim() === "Read" &&
        document.querySelectorAll(".dirty-dot").length === 0,
    );

    await page.locator('.mode-group button:has-text("Live")').click();
    await page.locator('.mode-group button.active:has-text("Live")').waitFor();

    // 3. Atomic edit on inactive background tab
    atomicWriteFile(bgFile, "# Bg Atomic v2\n");
    await waitOk(page, () =>
      document.querySelector(".status-notice")?.textContent?.includes("Reloaded bg.md"),
    );
    await page.locator('.tab-pill:has-text("bg.md")').click();
    await page.locator(".tab-pill.active", { hasText: "bg.md" }).waitFor();
    const atomicBackgroundOk = await waitOk(
      page,
      () =>
        document.querySelector(".cm-content")?.textContent?.includes("Bg Atomic v2") &&
        document.querySelectorAll(".dirty-dot").length === 0,
    );

    // 4 & 5. Dirty tab + unchanged focus does NOT false-conflict; atomic disk change triggers ConflictBanner
    await page.locator('.tab-pill:has-text("active.md")').click();
    await page.locator(".tab-pill.active", { hasText: "active.md" }).waitFor();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" LOCAL_EDIT");
    await waitOk(page, () => document.querySelectorAll(".dirty-dot").length === 1);

    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await new Promise((r) => setTimeout(r, 300));
    const dirtyFocusNoFalseConflict = (await page.locator(".conflict-wrap").count()) === 0;

    atomicWriteFile(activeFile, "# Disk Conflict Version\n");
    const conflictBannerShown = await page
      .locator(".conflict-wrap")
      .waitFor()
      .then(
        () => true,
        () => false,
      );
    const localEditPreserved = await page.evaluate(() =>
      Boolean(document.querySelector(".cm-content")?.textContent?.includes("LOCAL_EDIT")),
    );
    await page.locator('.conflict-wrap button:has-text("Reload From Disk")').click();
    const conflictResolvedOk = await waitOk(
      page,
      () =>
        document.querySelector(".conflict-wrap") === null &&
        document.querySelectorAll(".dirty-dot").length === 0 &&
        Boolean(
          document.querySelector(".cm-content")?.textContent?.includes("Disk Conflict Version"),
        ),
    );

    // 6. External delete shows deleted-banner without closing tab; recreating clears banner and reloads
    fs.unlinkSync(activeFile);
    const deletedBannerShown = await page
      .locator(".deleted-banner")
      .waitFor()
      .then(
        () => true,
        () => false,
      );
    const deletedTabKeptOpen =
      (await page.locator('.tab-pill:has-text("active.md")').count()) === 1;
    atomicWriteFile(activeFile, "# Recreated Active\n");
    const recreatedClearedBanner = await waitOk(
      page,
      () =>
        document.querySelector(".deleted-banner") === null &&
        Boolean(document.querySelector(".cm-content")?.textContent?.includes("Recreated Active")),
    );

    // 7. SVG Preview tab updates live on atomic edit while staying in Preview mode
    await page.locator('.tree-row:has-text("pic.svg")').click();
    await page.locator(".image-viewer img").waitFor();
    const svgSrcBefore = await page.locator(".image-viewer img").getAttribute("src");
    atomicWriteFile(
      svgFile,
      '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#98c379"/></svg>',
    );
    const svgPreviewUpdated = await waitOk(
      page,
      (prev) => {
        const img = document.querySelector(".image-viewer img");
        const mode = document.querySelector(".mode-group button.active")?.textContent?.trim();
        const src = img?.getAttribute("src") ?? "";
        return src !== prev && src.includes("98c379") && mode === "Preview";
      },
      svgSrcBefore,
    );

    // 8. Raster PNG image tab updates src and naturalWidth (1 -> 2) live on atomic edit
    await page.locator('.tree-row:has-text("img.png")').click();
    const pngLoadedInitial = await waitOk(page, () => {
      const img = document.querySelector(".image-viewer img");
      return Boolean(img?.complete && img.naturalWidth === 1);
    });
    const pngSrcBefore = await page.locator(".image-viewer img").getAttribute("src");
    atomicWriteFile(pngFile, makePng(2, 2));
    const pngUpdatedLive =
      pngLoadedInitial &&
      (await waitOk(
        page,
        (prev) => {
          const img = document.querySelector(".image-viewer img");
          const src = img?.getAttribute("src") ?? "";
          return Boolean(img?.complete && src !== prev && img.naturalWidth === 2);
        },
        pngSrcBefore,
      ));

    // 9. Open DiffViewer updates live when diffed file changes atomically on disk
    await page.keyboard.press("Control+Shift+G");
    await page.locator('.change-row:has-text("gitdiff.md")').click();
    await page.locator(".diff-viewer .diff-line.add").first().waitFor();
    atomicWriteFile(gitdiffFile, "# Git Diff File\nline one\nlive diff update\n");
    const diffViewerUpdated = await waitOk(page, () =>
      Boolean(document.querySelector(".diff-viewer")?.textContent?.includes("live diff update")),
    );
    await page.locator('.diff-actions button[aria-label="Close diff"]').click();

    // 10. Window-focus fallback reloads a file deeper than MAX_WATCH_DEPTH (depth 12 > 10)
    await page.locator('.tab-pill:has-text("deep.md")').click();
    await page.locator(".tab-pill.active", { hasText: "deep.md" }).waitFor();
    await waitOk(page, () =>
      Boolean(document.querySelector(".cm-content")?.textContent?.includes("Deep Initial")),
    );
    atomicWriteFile(deepFile, "# Deep Focus Reload\n");
    await new Promise((r) => setTimeout(r, 150));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const deepFocusReloaded = await waitOk(page, () =>
      Boolean(document.querySelector(".cm-content")?.textContent?.includes("Deep Focus Reload")),
    );

    // 11. Symlinked workspace root canonicalizes paths so external edit on real path reloads live
    const realWs = path.join(box.tmp, "real-sym-ws");
    const wsLink = path.join(box.tmp, "sym-link-ws");
    fs.mkdirSync(realWs, { recursive: true });
    const realSymFile = path.join(realWs, "sym.md");
    fs.writeFileSync(realSymFile, "# Symlink Initial\n");
    fs.symlinkSync(realWs, wsLink);
    symlinkApp = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(wsLink, [path.join(wsLink, "sym.md")]),
      cwd: wsLink,
      env: {
        ...box.env,
        INKSHINE_SOCKET_PATH: path.join(box.tmp, "sym-control.sock"),
      },
    });
    const symPage = await symlinkApp.firstWindow();
    symPage.setDefaultTimeout(5000);
    symPage.on("pageerror", (e) => errors.push(`sym pageerror: ${e.message}`));
    symPage.on("console", (m) => {
      if (m.type() === "error") errors.push(`sym console.error: ${m.text()}`);
    });
    await symPage.waitForSelector(".cm-content");
    await waitOk(symPage, () =>
      Boolean(document.querySelector(".cm-content")?.textContent?.includes("Symlink Initial")),
    );
    atomicWriteFile(realSymFile, "# Symlink Atomic Updated\n");
    const symlinkReloaded = await waitOk(symPage, () =>
      Boolean(
        document.querySelector(".cm-content")?.textContent?.includes("Symlink Atomic Updated"),
      ),
    );

    return {
      noErrors: errors.length === 0,
      errors,
      inplaceActiveOk,
      atomicLiveOk,
      atomicRawOk,
      atomicReadOk,
      atomicBackgroundOk,
      dirtyFocusNoFalseConflict,
      conflictBannerShown,
      localEditPreserved,
      conflictResolvedOk,
      deletedBannerShown,
      deletedTabKeptOpen,
      recreatedClearedBanner,
      svgPreviewUpdated,
      pngUpdatedLive,
      diffViewerUpdated,
      deepFocusReloaded,
      symlinkReloaded,
    };
  } finally {
    await symlinkApp?.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

// Verifies zero-byte open for missing trailing newline and trailing newline append on save.
async function trailingNewlineFlow() {
  const box = makeSandbox({ autosave: false });
  const noEolFile = path.join(box.ws, "no-eol.md");
  fs.writeFileSync(noEolFile, "no newline");
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [noEolFile]),
    cwd: box.ws,
    env: box.env,
  });
  const ok = (p) =>
    p.then(
      () => true,
      () => false,
    );
  const waitDisk = async (pred) => {
    for (let i = 0; i < 100; i += 1) {
      if (pred()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    await page.waitForSelector(".cm-content");
    await page.locator('.mode-group button:has-text("Raw")').click();
    await page.locator('.mode-group button:has-text("Read")').click();
    await page.locator('.mode-group button:has-text("Live")').click();
    const zeroByteBeforeSave =
      fs.readFileSync(noEolFile, "utf8") === "no newline" &&
      (await page.locator(".dirty-dot").count()) === 0;

    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Control+s");
    const trailingNewlineSaved = await waitDisk(
      () => fs.readFileSync(noEolFile, "utf8") === "no newline\n",
    );
    const cleanAndLineOne = await ok(
      page.waitForFunction(() => {
        const status = document.querySelector(".statusbar")?.textContent ?? "";
        return document.querySelectorAll(".dirty-dot").length === 0 && status.includes("Ln 1,");
      }),
    );

    return {
      zeroByteBeforeSave,
      trailingNewlineSaved,
      cleanAndLineOne,
    };
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

// Verifies About dialog opened from statusbar version button and Command Palette shows version.
async function aboutDialogFlow() {
  const box = makeSandbox({ autosave: false });
  const versionJsonPath = path.join(repoRoot, "packages", "shell", "dist", "version.json");
  const versionMeta = fs.existsSync(versionJsonPath)
    ? JSON.parse(fs.readFileSync(versionJsonPath, "utf8"))
    : JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const expectedVersion = `v${versionMeta.version}`;
  const noteFile = path.join(box.ws, "note.md");
  fs.writeFileSync(noteFile, "hello\n");
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(box.ws, [noteFile]),
    cwd: box.ws,
    env: box.env,
  });
  const ok = (p) =>
    p.then(
      () => true,
      () => false,
    );
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    await page.waitForSelector(".cm-content");

    const aboutDialog = page.locator('[role="dialog"][aria-label="About Inkshine"]');
    await page.locator("button.status-version").click();
    const aboutFromStatusbar =
      (await ok(aboutDialog.waitFor())) &&
      ((await aboutDialog.textContent()) ?? "").includes(expectedVersion);
    await page.keyboard.press("Escape");
    const aboutClosedOnEsc = await ok(aboutDialog.waitFor({ state: "hidden" }));

    await page.keyboard.press("Control+Shift+P");
    await page.locator(".palette-input").fill("About Inkshine");
    await page.keyboard.press("Enter");
    const aboutFromPalette =
      (await ok(aboutDialog.waitFor())) &&
      ((await aboutDialog.textContent()) ?? "").includes(expectedVersion);
    await aboutDialog.locator("button.about-close-btn").click();
    const aboutClosedOnBtn = await ok(aboutDialog.waitFor({ state: "hidden" }));

    return {
      aboutFromStatusbar,
      aboutClosedOnEsc,
      aboutFromPalette,
      aboutClosedOnBtn,
      expectedVersion,
    };
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

// Verifies CLI file launch reuses the closest existing known workspace instead of creating a new one from its parent dir.
async function cliKnownWorkspaceReuseFlow() {
  const box = makeSandbox({ autosave: false });
  const outerRoot = path.join(box.tmp, "outer-proj");
  const innerRoot = path.join(outerRoot, "nested-app");
  const deepSubDir = path.join(innerRoot, "docs", "specs");
  const deepFile = path.join(deepSubDir, "plan.md");
  const outerSubDir = path.join(outerRoot, "notes", "daily");
  const outerFile = path.join(outerSubDir, "log.md");
  fs.mkdirSync(deepSubDir, { recursive: true });
  fs.mkdirSync(outerSubDir, { recursive: true });
  fs.writeFileSync(deepFile, "# Nested Plan\n");
  fs.writeFileSync(outerFile, "# Outer Log\n");

  const knownPath = path.join(box.tmp, "data", "known-workspaces.json");
  fs.writeFileSync(
    knownPath,
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [
        { path: outerRoot, lastOpenedAt: 1000 },
        { path: innerRoot, lastOpenedAt: 2000 },
      ],
    }),
  );

  const ok = (p) =>
    p.then(
      () => true,
      () => false,
    );
  const readKnownPaths = () =>
    JSON.parse(fs.readFileSync(knownPath, "utf8")).workspaces.map((w) => w.path);

  let app1 = null;
  let app2 = null;
  try {
    app1 = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(deepSubDir, [deepFile]),
      cwd: deepSubDir,
      env: box.env,
    });
    const page1 = await app1.firstWindow();
    page1.setDefaultTimeout(5000);
    await page1.waitForSelector(".cm-content");
    const innerFileLoaded =
      (await ok(page1.locator(".tab-pill.active", { hasText: "plan.md" }).waitFor())) &&
      (await ok(
        page1.waitForFunction(() =>
          Boolean(document.querySelector(".cm-content")?.textContent?.includes("Nested Plan")),
        ),
      ));
    const innerRootCtx = await page1.evaluate(
      () => window.__inkshineHost?.initialContext?.workspaceRoot ?? null,
    );
    const innerSidebarOk = await ok(
      page1.waitForFunction(() =>
        Boolean(document.querySelector(".sidebar-root-label")?.textContent?.includes("nested-app")),
      ),
    );
    await app1.close();
    app1 = null;
    const knownAfterInner = readKnownPaths();
    const innerKnownOk =
      knownAfterInner.includes(innerRoot) && !knownAfterInner.includes(deepSubDir);

    app2 = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(outerSubDir, [outerFile]),
      cwd: outerSubDir,
      env: box.env,
    });
    const page2 = await app2.firstWindow();
    page2.setDefaultTimeout(5000);
    await page2.waitForSelector(".cm-content");
    const outerFileLoaded =
      (await ok(page2.locator(".tab-pill.active", { hasText: "log.md" }).waitFor())) &&
      (await ok(
        page2.waitForFunction(() =>
          Boolean(document.querySelector(".cm-content")?.textContent?.includes("Outer Log")),
        ),
      ));
    const outerRootCtx = await page2.evaluate(
      () => window.__inkshineHost?.initialContext?.workspaceRoot ?? null,
    );
    const outerSidebarOk = await ok(
      page2.waitForFunction(() =>
        Boolean(document.querySelector(".sidebar-root-label")?.textContent?.includes("outer-proj")),
      ),
    );
    await app2.close();
    app2 = null;
    const knownAfterOuter = readKnownPaths();
    const outerKnownOk =
      knownAfterOuter.includes(outerRoot) && !knownAfterOuter.includes(outerSubDir);

    return {
      innerFileLoaded,
      innerRootCtx,
      innerRootMatches: innerRootCtx === innerRoot,
      innerSidebarOk,
      innerKnownOk,
      outerFileLoaded,
      outerRootCtx,
      outerRootMatches: outerRootCtx === outerRoot,
      outerSidebarOk,
      outerKnownOk,
    };
  } finally {
    await app1?.close().catch(() => {});
    await app2?.close().catch(() => {});
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

function waitProcExit(proc, timeoutMs = 5000) {
  if (!proc) return Promise.resolve({ exited: false, exitCode: null });
  if (proc.exitCode !== null) {
    return Promise.resolve({ exited: true, exitCode: proc.exitCode });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ exited: proc.exitCode !== null, exitCode: proc.exitCode });
    }, timeoutMs);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ exited: true, exitCode: code });
    });
  });
}

// Verifies missing CLI file prompts before creating, respects closest known workspace, and exits cleanly on Cancel/Escape.
async function cliMissingFilePromptFlow() {
  const box = makeSandbox({ autosave: false });
  const knownRoot = path.join(box.tmp, "known-proj");
  const knownSubDir = path.join(knownRoot, "docs", "specs");
  const outsideDir = path.join(box.tmp, "outside-scratch");
  fs.mkdirSync(knownSubDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideCancelFile = path.join(outsideDir, "draft.md");
  const outsideEscapeFile = path.join(outsideDir, "escaped.md");
  const insideCreateFile = path.join(knownSubDir, "new-spec.md");
  const insideCancelFile = path.join(knownSubDir, "canceled-spec.md");

  const knownPath = path.join(box.tmp, "data", "known-workspaces.json");
  const hotExitPath = path.join(box.tmp, "data", "hot-exit.json");
  fs.writeFileSync(
    knownPath,
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [{ path: knownRoot, lastOpenedAt: 1000 }],
    }),
  );

  const ok = (p) =>
    p.then(
      () => true,
      () => false,
    );
  const readKnownPaths = () =>
    JSON.parse(fs.readFileSync(knownPath, "utf8")).workspaces.map((w) => w.path);
  const safeClose = async (app, proc) => {
    if (!app) return;
    if (proc && proc.exitCode !== null) return;
    await app.close().catch(() => {});
  };
  const ignoreClosed = (cause) => {
    if (!/closed/i.test(String(cause))) throw cause;
  };

  let app1 = null;
  let proc1 = null;
  let app2 = null;
  let proc2 = null;
  let app3 = null;
  let proc3 = null;
  let app4 = null;
  let proc4 = null;
  try {
    // 1. Missing file outside any workspace + click Cancel -> no file, no known workspace, no hot-exit, app exits
    app1 = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(outsideDir, [outsideCancelFile]),
      cwd: outsideDir,
      env: box.env,
    });
    proc1 = app1.process();
    const page1 = await app1.firstWindow();
    page1.setDefaultTimeout(5000);
    const dialog1 = page1.locator('[role="dialog"][aria-label="Create missing file"]');
    const cancelOutsideDialogShown = await ok(dialog1.waitFor());
    const cancelOutsideText = (await dialog1.textContent()) ?? "";
    const cancelOutsideNoSelector =
      (await page1.locator('[role="dialog"][aria-label="Workspaces"]').count()) === 0;
    const cancelOutsideCopyOk =
      cancelOutsideText.includes("draft.md") &&
      cancelOutsideText.includes(outsideCancelFile) &&
      cancelOutsideText.includes("Create file and open new workspace") &&
      cancelOutsideText.includes(outsideDir);
    await dialog1.locator("button.create-file-cancel-btn").click().catch(ignoreClosed);
    const exit1 = await waitProcExit(proc1);
    if (exit1.exited) app1 = null;
    const knownAfterCancelOutside = readKnownPaths();
    const cancelOutsideOk =
      cancelOutsideDialogShown &&
      cancelOutsideNoSelector &&
      cancelOutsideCopyOk &&
      exit1.exited &&
      exit1.exitCode === 0 &&
      !fs.existsSync(outsideCancelFile) &&
      !knownAfterCancelOutside.includes(outsideDir) &&
      !fs.existsSync(hotExitPath);

    // 2. Missing file inside existing known workspace + click Create File -> creates inside knownRoot, opens it, no subfolder workspace
    app2 = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(knownSubDir, [insideCreateFile]),
      cwd: knownSubDir,
      env: box.env,
    });
    proc2 = app2.process();
    const page2 = await app2.firstWindow();
    page2.setDefaultTimeout(5000);
    const dialog2 = page2.locator('[role="dialog"][aria-label="Create missing file"]');
    const createInsideDialogShown = await ok(dialog2.waitFor());
    const createInsideText = (await dialog2.textContent()) ?? "";
    const createInsideCopyOk =
      createInsideText.includes("new-spec.md") &&
      createInsideText.includes(insideCreateFile) &&
      createInsideText.includes("Create in workspace known-proj") &&
      createInsideText.includes(knownRoot) &&
      !createInsideText.includes("open new workspace");
    await dialog2.locator("button.create-file-confirm-btn").click();
    const createInsideDialogClosed = await ok(dialog2.waitFor({ state: "hidden" }));
    const createInsideTabOpened = await ok(
      page2.locator(".tab-pill.active", { hasText: "new-spec.md" }).waitFor(),
    );
    const createInsideEditorVisible = await ok(page2.locator(".cm-content").waitFor());
    const createInsideSidebarOk = await ok(
      page2.waitForFunction(() =>
        Boolean(document.querySelector(".sidebar-root-label")?.textContent?.includes("known-proj")),
      ),
    );
    await safeClose(app2, proc2);
    app2 = null;
    const knownAfterCreateInside = readKnownPaths();
    const createInsideOk =
      createInsideDialogShown &&
      createInsideCopyOk &&
      createInsideDialogClosed &&
      createInsideTabOpened &&
      createInsideEditorVisible &&
      createInsideSidebarOk &&
      fs.existsSync(insideCreateFile) &&
      knownAfterCreateInside.includes(knownRoot) &&
      !knownAfterCreateInside.includes(knownSubDir);

    // 3. Missing file inside existing known workspace + click Cancel -> no file, no subfolder workspace, app exits
    app3 = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(knownSubDir, [insideCancelFile]),
      cwd: knownSubDir,
      env: box.env,
    });
    proc3 = app3.process();
    const page3 = await app3.firstWindow();
    page3.setDefaultTimeout(5000);
    const dialog3 = page3.locator('[role="dialog"][aria-label="Create missing file"]');
    const cancelInsideDialogShown = await ok(dialog3.waitFor());
    const cancelInsideText = (await dialog3.textContent()) ?? "";
    const cancelInsideCopyOk =
      cancelInsideText.includes("canceled-spec.md") &&
      cancelInsideText.includes("Create in workspace known-proj") &&
      cancelInsideText.includes(knownRoot);
    await dialog3.locator("button.create-file-cancel-btn").click().catch(ignoreClosed);
    const exit3 = await waitProcExit(proc3);
    if (exit3.exited) app3 = null;
    const knownAfterCancelInside = readKnownPaths();
    const cancelInsideOk =
      cancelInsideDialogShown &&
      cancelInsideCopyOk &&
      exit3.exited &&
      exit3.exitCode === 0 &&
      !fs.existsSync(insideCancelFile) &&
      !knownAfterCancelInside.includes(knownSubDir);

    // 4. Missing file outside any workspace + press Escape -> no file, no new workspace, app exits
    app4 = await _electron.launch({
      executablePath: electronBin,
      args: launchArgs(outsideDir, [outsideEscapeFile]),
      cwd: outsideDir,
      env: box.env,
    });
    proc4 = app4.process();
    const page4 = await app4.firstWindow();
    page4.setDefaultTimeout(5000);
    const dialog4 = page4.locator('[role="dialog"][aria-label="Create missing file"]');
    const escapeOutsideDialogShown = await ok(dialog4.waitFor());
    await page4.keyboard.press("Escape").catch(ignoreClosed);
    const exit4 = await waitProcExit(proc4);
    if (exit4.exited) app4 = null;
    const knownAfterEscapeOutside = readKnownPaths();
    const escapeOutsideOk =
      escapeOutsideDialogShown &&
      exit4.exited &&
      exit4.exitCode === 0 &&
      !fs.existsSync(outsideEscapeFile) &&
      !knownAfterEscapeOutside.includes(outsideDir);

    return {
      cancelOutsideOk,
      createInsideOk,
      cancelInsideOk,
      escapeOutsideOk,
      exit1,
      exit3,
      exit4,
      cancelOutsideCopyOk,
      createInsideCopyOk,
      cancelInsideCopyOk,
      knownAfterCancelOutside,
      knownAfterCreateInside,
      knownAfterCancelInside,
      knownAfterEscapeOutside,
    };
  } finally {
    await safeClose(app1, proc1);
    await safeClose(app2, proc2);
    await safeClose(app3, proc3);
    await safeClose(app4, proc4);
    fs.rmSync(box.tmp, { recursive: true, force: true });
  }
}

async function main() {
  if (!electronBin) throw new Error("No Electron binary found (set INKSHINE_ELECTRON_BIN).");
  if (!fs.existsSync(mainBundle)) throw new Error(`Missing ${mainBundle}. Run "pnpm build" first.`);

  const started = Date.now();
  const { tmp, ws, other, missing, env } = makeSandbox();
  const app = await _electron.launch({
    executablePath: electronBin,
    args: launchArgs(ws, [path.join(ws, "sample.md")]),
    cwd: ws,
    env,
  });

  const errors = [];
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });
    // Resolves true once the in-page predicate holds, false on timeout
    const until = (fn, arg) =>
      page.waitForFunction(fn, arg, { timeout: 5000 }).then(
        () => true,
        () => false,
      );

    await page.waitForSelector(".cm-content");
    await page.waitForSelector(".ink-table-row a");

    const autoFocusedOnOpen = await until(() =>
      Boolean(document.activeElement?.closest(".cm-editor")),
    );

    // Issue #1: no custom window controls on Linux/Hyprland
    const winControlsCount = await page.locator(".win-controls").count();

    // Issue #6: table links use accent color; body rows flush; bold-wrapped links render
    const tableStyleCheck = await page.evaluate(() => {
      const a = document.querySelector(".ink-table-row a");
      const bodyRows = [...document.querySelectorAll('[data-widget="table-body-row"]')];
      let bodyRowGapPx = null;
      if (bodyRows.length >= 2) {
        const r0 = bodyRows[0].getBoundingClientRect();
        const r1 = bodyRows[1].getBoundingClientRect();
        bodyRowGapPx = Number((r1.top - r0.bottom).toFixed(2));
      }
      const links = [...document.querySelectorAll(".ink-table-row a")].map((el) => el.textContent);
      return {
        linkColor: a ? getComputedStyle(a).color : null,
        bodyRowGapPx,
        boldWrappedLinksOk: links.includes("VS Code") && links.includes("atomic"),
      };
    });

    // Issue #7: code fence shows copy chip, raw backticks hidden
    const codeChipText = await page.locator(".ink-code-copy-chip").first().textContent();
    const hasVisibleBackticks = await page.evaluate(() =>
      document.querySelector(".cm-content")?.textContent?.includes("```"),
    );

    // Clicking inside column 2 of the rendered header row lands the cursor inside that cell
    const headerCol2 = page.locator('[data-widget="table-header-row"] .ink-table-cell').nth(1);
    const box = await headerCol2.boundingBox();
    if (box) await page.mouse.click(box.x + 14, box.y + box.height / 2);
    const colOk = await until(
      () =>
        Number(/Col (\d+)/.exec(document.querySelector(".statusbar")?.textContent ?? "")?.[1]) >= 8,
    );
    const statusAfterTableClick = (await page.locator(".statusbar").textContent()) ?? "";
    const clickedCellCol = Number(/Col (\d+)/.exec(statusAfterTableClick)?.[1] ?? 1);

    // Issues #2/#3: ArrowDown enters the table header then body row; only the active row is raw
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+Home");
    const tableRowState = () => ({
      headerWidgets: document.querySelectorAll('[data-widget="table-header-row"]').length,
      bodyWidgets: document.querySelectorAll('[data-widget="table-body-row"]').length,
      activeRawLines: document.querySelectorAll(".ink-table-raw-active").length,
    });
    let enteredTableHeader = false;
    let tableStateOk = false;
    for (let i = 0; i < 15; i += 1) {
      await page.keyboard.press("ArrowDown");
      const st = await page.evaluate(tableRowState);
      if (st.headerWidgets === 0 && st.bodyWidgets === 2 && st.activeRawLines === 1) {
        enteredTableHeader = true;
      }
      if (st.headerWidgets === 1 && st.bodyWidgets === 1 && st.activeRawLines === 1) {
        tableStateOk = enteredTableHeader;
        break;
      }
    }
    const tableStateOnRow7 = await page.evaluate(tableRowState);

    // Issue #4: typing sets dirty, full undo clears it
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("X");
    const dirtyAfterEdit = await until(() => document.querySelectorAll(".dirty-dot").length === 1);
    await page.keyboard.press("Control+z");
    const cleanAfterUndo = await until(() => document.querySelectorAll(".dirty-dot").length === 0);

    // Issue #8: sidebar `+` creates a file inline (and on disk) without window.prompt()
    await page.locator('button[title="New file in workspace root (Ctrl+Shift+N)"]').click();
    await page.locator(".root-create-input").fill("created-inline.md");
    await page.keyboard.press("Enter");
    const createdTabVisible = await page
      .locator('.tab-name:has-text("created-inline.md")')
      .waitFor()
      .then(
        () => true,
        () => false,
      );
    const createdOnDisk = fs.existsSync(path.join(ws, "created-inline.md"));

    // Issue #8b: folder row `+` button exists
    await page.locator('.tree-row:has-text("plans")').hover();
    const folderPlusCount = await page.locator('button[title="New file in plans"]').count();

    // M2.5 #3: directories render collapsed by default, and Expand All / Collapse All toggle them
    const collapsedByDefault = (await page.locator('.tree-row:has-text("large.md")').count()) === 0;
    await page.locator('button[aria-label="Expand all folders"]').click();
    const expandedAfterExpandAll = await until(
      () => document.querySelectorAll(".tree-row").length >= 4,
    );
    await page.locator('button[aria-label="Collapse all folders"]').click();
    const collapsedAfterCollapseAll = await until(
      () =>
        ![...document.querySelectorAll(".tree-row")].some((el) =>
          el.textContent?.includes("large.md"),
        ),
    );
    await page.locator('.tree-row:has-text("plans")').click();

    // M2.5 #1: external file creation auto-refreshes the sidebar tree
    fs.writeFileSync(path.join(ws, "external-new.md"), "# Created externally\n");
    const externalAutoRefreshed = await until(() =>
      [...document.querySelectorAll(".tree-row")].some((el) =>
        el.textContent?.includes("external-new.md"),
      ),
    );

    // M2.5 #4: sidebar horizontal drag resize
    const resizerBox = await page.locator(".sidebar-resizer").boundingBox();
    const widthBeforeResize = await page.evaluate(
      () => document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0,
    );
    if (resizerBox) {
      await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + 80);
      await page.mouse.down();
      await page.mouse.move(resizerBox.x + resizerBox.width / 2 + 60, resizerBox.y + 80);
      await page.mouse.up();
    }
    const sidebarResized = await until(
      (prev) =>
        (document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0) >= prev + 40,
      widthBeforeResize,
    );

    // M2.5 #7: Ctrl+Shift+B toggles sidebar even while focused in editor (including Vim mode)
    await page.locator('button[title="Toggle Vim mode"]').click();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+Shift+B");
    const sidebarToggledOffInVim = await until(() => document.querySelector(".sidebar") === null);
    await page.keyboard.press("Control+Shift+B");
    const sidebarToggledOnInVim = await until(() => document.querySelector(".sidebar") !== null);
    await page.locator('button[title="Toggle Vim mode"]').click();

    // M2.5 #9: clear buttons in both in-file Ctrl+F search and sidebar Search in folder
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+f");
    await page.locator(".ink-cm-search-input[name='search']").fill("Sample");
    await page.locator(".ink-cm-search-clear").click();
    const inFileSearchCleared = await until(
      () => (document.querySelector(".ink-cm-search-input[name='search']")?.value ?? "x") === "",
    );
    await page.keyboard.press("Escape");

    await page.locator('.sidebar-tabs button:has-text("Search")').click();
    await page.locator(".search-controls input").fill("Sample");
    await page.locator(".search-controls .clear-btn").click();
    const folderSearchCleared = await until(
      () => (document.querySelector(".search-controls input")?.value ?? "x") === "",
    );
    // Ctrl+Shift+E switches back to Files tab
    await page.keyboard.press("Control+Shift+E");
    const filesShortcutWorked = await until(() =>
      Boolean(
        document.querySelector(".sidebar-tabs button.active")?.textContent?.includes("Files"),
      ),
    );

    // KaTeX inline & block math rendered in sample.md
    await page.locator('.tab-pill:has-text("sample.md")').click();
    const mathRendered = await until(
      () =>
        document.querySelectorAll(".ink-math-inline .katex").length >= 1 &&
        document.querySelectorAll(".ink-math-block .katex").length >= 1,
    );

    // Alt+Z toggles Word Wrap off and back on
    await page.keyboard.press("Alt+z");
    const wrapToggledOff = await until(
      () =>
        !document
          .querySelector('button[title="Toggle Word Wrap (Alt+Z)"]')
          ?.classList.contains("active"),
    );
    await page.keyboard.press("Alt+z");
    const wrapToggledOn = await until(() =>
      Boolean(
        document
          .querySelector('button[title="Toggle Word Wrap (Alt+Z)"]')
          ?.classList.contains("active"),
      ),
    );

    // Issue #5: large multi-table doc scrolls to bottom and back to top cleanly in Live and Read
    await page.locator('.tree-row:has-text("large.md")').click();
    await page.locator('.tab-name:has-text("large.md")').waitFor();

    // M2.5 #5: mouse wheel over tab bar cycles active tab like Chrome
    const activeBeforeWheel = await page.locator(".tab-pill.active .tab-name").textContent();
    const stripBox = await page.locator(".tabs-strip").boundingBox();
    if (stripBox) {
      await page.mouse.move(stripBox.x + 40, stripBox.y + stripBox.height / 2);
      await page.mouse.wheel(0, 120);
    }
    const tabWheelCycled = await until(
      (prev) => document.querySelector(".tab-pill.active .tab-name")?.textContent !== prev,
      activeBeforeWheel,
    );
    // Switch back to large.md for scroll check
    await page.locator('.tab-pill:has-text("large.md")').click();
    const scrollCheck = async (modeLabel) => {
      await page.locator(`.mode-group button:has-text("${modeLabel}")`).click();
      await page.locator(`.mode-group button.active:has-text("${modeLabel}")`).waitFor();
      await page.locator(".cm-scroller").waitFor();
      const initialMax = await page.evaluate(
        () => document.querySelector(".cm-scroller").scrollHeight,
      );
      await page.evaluate(() => {
        const s = document.querySelector(".cm-scroller");
        s.scrollTop = s.scrollHeight;
      });
      const reachedBottom = await until(() => {
        const s = document.querySelector(".cm-scroller");
        return s.scrollTop > 0 && s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
      });
      await page.evaluate(() => {
        document.querySelector(".cm-scroller").scrollTop = 0;
      });
      const returnedToZero = await until(() => {
        const s = document.querySelector(".cm-scroller");
        return (
          s.scrollTop === 0 &&
          document.querySelectorAll(
            '[data-widget="table-header-row"], [data-widget="table-body-row"]',
          ).length > 0
        );
      });
      const topTableRowsVisible = await page.evaluate(
        () =>
          document.querySelectorAll(
            '[data-widget="table-header-row"], [data-widget="table-body-row"]',
          ).length,
      );
      return { initialMax, reachedBottom, returnedToZero, topTableRowsVisible };
    };
    const liveScroll = await scrollCheck("Live");
    const readScroll = await scrollCheck("Read");

    // Per-tab scroll isolation: scroll large.md down, switch to sample.md (must be at 0), switch back (must restore)
    await page.locator('.mode-group button:has-text("Live")').click();
    await page.locator('.mode-group button.active:has-text("Live")').waitFor();
    await page.evaluate(() => {
      const s = document.querySelector(".cm-scroller");
      if (s) s.scrollTop = 600;
    });
    const largeScrolledDown = await until(
      () => (document.querySelector(".cm-scroller")?.scrollTop ?? 0) >= 400,
    );
    await page.locator('.tab-pill:has-text("sample.md")').click();
    await page.locator('.tab-pill.active:has-text("sample.md")').waitFor();
    const sampleNotLeakedScroll = await until(
      () => (document.querySelector(".cm-scroller")?.scrollTop ?? 999) === 0,
    );
    await page.locator('.tab-pill:has-text("large.md")').click();
    await page.locator('.tab-pill.active:has-text("large.md")').waitFor();
    const largeScrollRestored = await until(
      () => (document.querySelector(".cm-scroller")?.scrollTop ?? 0) >= 400,
    );
    const perTabScrollIsolated = largeScrolledDown && sampleNotLeakedScroll && largeScrollRestored;

    // Workspace selector: list, sort, forget, then switch this window to another folder
    const readJson = (file) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(tmp, "data", file), "utf8"));
      } catch {
        return null;
      }
    };
    const waitForNode = async (cond) => {
      for (const end = Date.now() + 5000; Date.now() < end; ) {
        if (cond()) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return cond();
    };
    const rowOrderIs = (expected) =>
      until(
        (exp) =>
          JSON.stringify(
            [...document.querySelectorAll(".ws-row")].map((r) => r.dataset.path).filter(Boolean),
          ) === exp,
        JSON.stringify(expected),
      );
    const selector = page.locator('[role="dialog"][aria-label="Workspaces"]');
    const rootLabelHas = (name) =>
      until((n) => document.querySelector(".sidebar-root-label")?.textContent?.includes(n), name);

    // "Here" with an unsaved tab is refused and nothing changes
    await page.locator('.tab-pill:has-text("sample.md")').click();
    await until(() => Boolean(document.activeElement?.closest(".cm-editor")));
    await page.keyboard.press("Control+End");
    await page.keyboard.type("Z");
    const wsDirtyBefore = await until(() => document.querySelectorAll(".dirty-dot").length === 1);
    await page.keyboard.press("Control+Shift+O");
    await selector.waitFor();
    const wsNoHereButton =
      (await page.locator('.ws-actions button:has-text("Here")').count()) === 0;
    await page.locator('.ws-row[aria-label="Open aaa-other in this window"]').click();
    const wsDirtyRefused =
      (await until(() =>
        document.querySelector(".status-notice")?.textContent?.includes("Unsaved changes"),
      )) &&
      (await rootLabelHas("ws")) &&
      (await page.locator(".dirty-dot").count()) === 1;
    await page.keyboard.press("Escape");
    await selector.waitFor({ state: "hidden" });
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+z");
    const wsDirtyUndone = await until(() => document.querySelectorAll(".dirty-dot").length === 0);

    await page.keyboard.press("Control+Shift+O");
    await selector.waitFor();
    const wsRecentOrder = await rowOrderIs([ws, other, missing]);
    const wsMissingDimmed =
      (await page.locator(`.ws-row.missing[data-path="${missing}"]`).count()) === 1;
    await page.locator(".ws-sort").click();
    const wsNameOrder = await rowOrderIs([other, ws, missing]);
    await page.locator('button[aria-label="Forget zeta-missing"]').click();
    const wsForgotInUi = await rowOrderIs([other, ws]);
    const wsForgotOnDisk = await waitForNode(
      () => readJson("known-workspaces.json")?.workspaces.length === 2,
    );
    await page.locator('.ws-row[aria-label="Open aaa-other in this window"]').click();
    const wsSwitchedHere = await rootLabelHas("aaa-other");
    const wsTabsCleared = await until(() => document.querySelectorAll(".tab-pill").length === 0);
    const wsHotExitPointsToNewRoot = await waitForNode(
      () => readJson("hot-exit.json")?.windows.at(-1)?.workspaceRoot === other,
    );
    await page.reload();
    const wsReloadKeepsNewRoot = await rootLabelHas("aaa-other");

    // Bare relaunch reopens only the most recent window (the switched-to folder), no selector
    await app.close();
    const relaunch = await bareLaunch(env, tmp);
    // First run (fresh state, no folder): empty window opens the workspace selector
    const fresh = makeSandbox();
    fs.rmSync(path.join(fresh.tmp, "data", "known-workspaces.json"));
    const firstRun = await bareLaunch(fresh.env, fresh.tmp);
    fs.rmSync(fresh.tmp, { recursive: true, force: true });

    let lineEndings;
    const wikilinks = await wikilinksFlow(process.env.INKSHINE_E2E_SCREENSHOT);
    const m3 = await m3GitDiffAndReviewFlow();
    const externalReload = await externalReloadFlow();
    const trailingNewline = await trailingNewlineFlow();
    const aboutDialog = await aboutDialogFlow();
    const cliKnownWorkspaceReuse = await cliKnownWorkspaceReuseFlow();
    const cliMissingFilePrompt = await cliMissingFilePromptFlow();
    const checks = {
      noErrors: errors.length === 0,
      autoFocusedOnOpen,
      clickedTableCol2PositionedInsideCell: colOk,
      issue1_windowControlsHiddenOnLinux: winControlsCount === 0,
      issue2and3_keyboardEntersTableAndOnlyActiveRowRaw: tableStateOk,
      issue4_dirtySetOnEditClearedOnUndo: dirtyAfterEdit && cleanAfterUndo,
      issue5_largeDocScrollLive:
        liveScroll.reachedBottom && liveScroll.returnedToZero && liveScroll.topTableRowsVisible > 0,
      issue5_largeDocScrollRead:
        readScroll.reachedBottom && readScroll.returnedToZero && readScroll.topTableRowsVisible > 0,
      issue6_tableLinkUsesAccentColor: tableStyleCheck.linkColor === "rgb(125, 174, 163)",
      tableRowsFlush:
        tableStyleCheck.bodyRowGapPx !== null && Math.abs(tableStyleCheck.bodyRowGapPx) <= 2,
      nestedBoldLinksInTableRendered: tableStyleCheck.boldWrappedLinksOk,
      issue7_codeFenceTopLeftChipNoBackticks: codeChipText === "typescript" && !hasVisibleBackticks,
      issue8_inlineCreateWorksAndFolderPlusPresent:
        createdTabVisible && createdOnDisk && folderPlusCount === 1,
      workspaceSelector_listSortForget:
        wsNoHereButton &&
        wsRecentOrder &&
        wsMissingDimmed &&
        wsNameOrder &&
        wsForgotInUi &&
        wsForgotOnDisk,
      m25_collapsedDefaultAndExpandCollapseAll:
        collapsedByDefault && expandedAfterExpandAll && collapsedAfterCollapseAll,
      m25_externalAutoRefresh: externalAutoRefreshed,
      m25_sidebarResize: sidebarResized,
      m25_tabWheelCyclesActiveTab: tabWheelCycled,
      m25_ctrlShiftBTogglesSidebarInVim: sidebarToggledOffInVim && sidebarToggledOnInVim,
      m25_searchClearButtons: inFileSearchCleared && folderSearchCleared,
      m26_filesShortcutCtrlShiftE: filesShortcutWorked,
      m26_katexMathRendered: mathRendered,
      m26_wordWrapToggleAltZ: wrapToggledOff && wrapToggledOn,
      m26_imageViewerFitAndZoom: wikilinks.imageViewerOk,
      m27_svgRawToggleOk: wikilinks.svgRawToggleOk,
      m27_markdownLinksClickable: wikilinks.mdLinkClickOk,
      m27_inlineMarkdownInLinkLabels: wikilinks.formattedLinkLabelOk,
      m27_navBackForwardAcrossSectionsAndFiles: wikilinks.navHistoryOk,
      m27_perTabScrollIsolated: perTabScrollIsolated,
      m26_backlinksOffByDefault: wikilinks.backlinksOffByDefault,
      workspaceSelector_dirtyTabsBlockSwitchHere: wsDirtyBefore && wsDirtyRefused && wsDirtyUndone,
      workspaceSelector_switchInPlace:
        wsSwitchedHere && wsTabsCleared && wsHotExitPointsToNewRoot && wsReloadKeepsNewRoot,
      bareLaunch_reopensMostRecentWindowOnly:
        relaunch.windows === 1 &&
        relaunch.rootLabel.includes("aaa-other") &&
        !relaunch.selectorShown,
      bareLaunch_firstRunShowsWorkspaceSelector: firstRun.selectorShown,
      m2_wikilinksStyledAndMissingMarked: wikilinks.styled && wikilinks.missingStyled,
      m2_ctrlClickOpensNote: wikilinks.openedB,
      m2_backlinksPanelListsAndOpens: wikilinks.backlinksListed && wikilinks.backlinkOpens,
      m2_ctrlClickMissingCreatesNote: wikilinks.createdOnDisk && wikilinks.nowResolved,
      m2_autocompleteInsertsLink: wikilinks.offered && wikilinks.inserted,
      m2_aliasAndCtrlEnter: wikilinks.aliasShown && wikilinks.ctrlEnterOpens,
      m2_readingModeStyledAndClickOpens: wikilinks.readingStyled && wikilinks.readingClickOpens,
      m2_rawModePlain: wikilinks.rawPlain,
      m2_nestedListLineRenders: wikilinks.nestedListRenders,
      m2_binaryNeverOpensAsText: wikilinks.binaryRefused,
      m2_missingMediaLinkNotCreatedAsNote: wikilinks.missingMediaNotCreated,
      m3_changesPanelAndDiffViewer:
        m3.changesListed && m3.diffOpened && m3.hunkNavVisible && m3.splitRendered,
      m3_inlineReviewCommentAndPrompt:
        m3.commentInlineAndListed &&
        m3.promptCopied &&
        m3.reviewExported &&
        m3.fileLevelCommentAdded &&
        m3.commentResolved,
      close_autosaveOnWritesFile: await closeKeepsEdits(true),
      close_autosaveOffKeepsHotExit: await closeKeepsEdits(false),
      ...(await lineEndingsAndBackgroundTab().then((r) => {
        lineEndings = r;
        return {
          crlf_editAndSaveKeepsCrlf: r.crlfKept,
          backgroundTab_editAfterReloadIsTrackedAndSaved: r.bgDirty && r.bgAutosaved,
        };
      })),
      externalReload_noErrors: externalReload.noErrors,
      externalReload_inplaceActive: externalReload.inplaceActiveOk,
      externalReload_atomicAcrossAllModes:
        externalReload.atomicLiveOk && externalReload.atomicRawOk && externalReload.atomicReadOk,
      externalReload_atomicBackgroundTab: externalReload.atomicBackgroundOk,
      externalReload_dirtyConflictAndReload:
        externalReload.dirtyFocusNoFalseConflict &&
        externalReload.conflictBannerShown &&
        externalReload.localEditPreserved &&
        externalReload.conflictResolvedOk,
      externalReload_deleteAndRecreate:
        externalReload.deletedBannerShown &&
        externalReload.deletedTabKeptOpen &&
        externalReload.recreatedClearedBanner,
      externalReload_svgAndPngLive:
        externalReload.svgPreviewUpdated && externalReload.pngUpdatedLive,
      externalReload_diffViewerLive: externalReload.diffViewerUpdated,
      externalReload_deepFocusFallback: externalReload.deepFocusReloaded,
      externalReload_symlinkWorkspace: externalReload.symlinkReloaded,
      trailingNewline_zeroByteBeforeSaveAndAppendOnSave:
        trailingNewline.zeroByteBeforeSave &&
        trailingNewline.trailingNewlineSaved &&
        trailingNewline.cleanAndLineOne,
      aboutDialog_statusbarAndPaletteShowVersion:
        aboutDialog.aboutFromStatusbar &&
        aboutDialog.aboutClosedOnEsc &&
        aboutDialog.aboutFromPalette &&
        aboutDialog.aboutClosedOnBtn,
      cliKnownWorkspaceReuse_picksClosestKnownRoot:
        cliKnownWorkspaceReuse.innerFileLoaded &&
        cliKnownWorkspaceReuse.innerRootMatches &&
        cliKnownWorkspaceReuse.innerSidebarOk &&
        cliKnownWorkspaceReuse.innerKnownOk &&
        cliKnownWorkspaceReuse.outerFileLoaded &&
        cliKnownWorkspaceReuse.outerRootMatches &&
        cliKnownWorkspaceReuse.outerSidebarOk &&
        cliKnownWorkspaceReuse.outerKnownOk,
      cliMissingFilePrompt_cancelOutsideExitsCleanly: cliMissingFilePrompt.cancelOutsideOk,
      cliMissingFilePrompt_createInsideKnownWorkspace: cliMissingFilePrompt.createInsideOk,
      cliMissingFilePrompt_cancelInsideKnownWorkspaceExits: cliMissingFilePrompt.cancelInsideOk,
      cliMissingFilePrompt_escapeOutsideExitsCleanly: cliMissingFilePrompt.escapeOutsideOk,
    };
    const failed = Object.keys(checks).filter((k) => !checks[k]);

    console.log(
      JSON.stringify(
        {
          checks,
          details: {
            errors,
            clickedCellCol,
            tableStateOnRow7,
            tableLinkColor: tableStyleCheck.linkColor,
            tableBodyRowGapPx: tableStyleCheck.bodyRowGapPx,
            liveScroll,
            readScroll,
            relaunch,
            firstRun,
            lineEndings,
            wikilinks,
            m3,
            externalReload,
            trailingNewline,
            aboutDialog,
            cliKnownWorkspaceReuse,
            cliMissingFilePrompt,
          },
          failed,
          ms: Date.now() - started,
        },
        null,
        2,
      ),
    );
    process.exitCode = failed.length === 0 ? 0 : 1;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
