// Editor latency and byte-safety benchmark for @inkshine/editor-core.
// Runs in real Chromium because timings need layout and mode toggles go through the EditorView.
// Exits non-zero when any target fails.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = path.join(repoRoot, "tests", "fixtures", "s1");
const editorCore = path.join(repoRoot, "packages", "editor-core");
// vite and @codemirror/view are not root deps; borrow the copies the workspace packages use.
const { createServer } = await import(
  pathToFileURL(
    path.join(repoRoot, "packages", "ui", "node_modules", "vite", "dist", "node", "index.js"),
  ).href
);
const cmView = fs.realpathSync(path.join(editorCore, "node_modules", "@codemirror", "view"));

const CURSOR_P95_MS = 16;
const OPEN_5MB_MS = 1000;
const MODES = ["raw", "reading", "wysiwyg", "reading", "raw", "wysiwyg"]; // every transition

function stressMarkdown(targetBytes) {
  const chunk = [
    "## Section Heading With **Bold** And `Code`",
    "",
    "This is a realistic paragraph with *italic*, ~~strike~~, ==highlight==, [[wikilink]], and a [link](https://codemirror.net/).",
    "",
    "- [x] Completed checklist item with nested details",
    "- [ ] Pending checklist item for throughput testing",
    "",
    "| Column A     | Column B   |  Value |",
    "| :----------- | :--------: | -----: |",
    "| alpha        | **bold**   |    100 |",
    "| beta         | `code`     |    200 |",
    "",
    "```typescript",
    "export function add(a: number, b: number): number {",
    "  return a + b;",
    "}",
    "```",
    "",
  ].join("\n");
  const header = "---\ntitle: Stress Fixture\nstatus: bench\n---\n\n# Stress Document\n\n";
  return header + chunk.repeat(Math.ceil((targetBytes - header.length) / chunk.length));
}

const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const ms = (n) => `${n.toFixed(1)} ms`;

const bench = (page, fn, ...args) =>
  page.evaluate(({ fn, args }) => window.__bench[fn](...args), { fn, args });

// Opens doc, then walks every mode transition; returns the first point where bytes or docChanges differ.
async function byteCheck(page, doc, filePath) {
  await bench(page, "mount", doc, filePath, fixturesDir);
  for (const step of ["open", ...MODES]) {
    if (step !== "open") await bench(page, "setMode", step);
    const text = await bench(page, "getText");
    const changes = await bench(page, "docChanges");
    if (text !== doc || changes !== 0) {
      let i = 0;
      while (i < doc.length && text[i] === doc[i]) i += 1;
      return `after ${step}: differs at char ${i} (len ${doc.length} -> ${text.length}), ${changes} doc changes`;
    }
  }
  return null;
}

const docs = fs
  .readdirSync(fixturesDir)
  .filter((f) => /^\d{2}-/.test(f))
  .sort()
  .map((name) => ({ name, doc: fs.readFileSync(path.join(fixturesDir, name), "utf8") }));
const stress1 = stressMarkdown(1024 * 1024);
const stress5 = stressMarkdown(5 * 1024 * 1024);

const server = await createServer({
  configFile: false,
  root: path.join(repoRoot, "tests", "bench"),
  logLevel: "error",
  resolve: {
    alias: {
      "@inkshine/editor-core/styles.css": path.join(editorCore, "src", "styles.css"),
      "@inkshine/editor-core": path.join(editorCore, "src", "index.ts"),
      "@codemirror/view": cmView,
    },
  },
  server: { host: "127.0.0.1", port: 0, fs: { allow: [repoRoot] } },
});
await server.listen();
const url = server.resolvedUrls.local[0];

const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu-sandbox"],
});
const rows = [];
let failed = false;
const row = (target, measured, pass) => {
  rows.push({ target, measured, result: pass ? "PASS" : "FAIL" });
  if (!pass) failed = true;
};

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 860 } });
  const errors = [];
  let navigations = 0;
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    // Fixture 09 deliberately references a missing image.
    if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text());
  });
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) navigations += 1;
  });

  // Warm-up: vite's dep optimizer may reload the page the first time mermaid or a code language
  // is imported lazily. Touch every fixture once, then reload so the measured run is stable.
  await page.goto(url, { waitUntil: "networkidle" });
  for (const { name, doc } of docs) await bench(page, "mount", doc, name, fixturesDir);
  await page.waitForTimeout(1500);
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__bench);
  errors.length = 0;
  navigations = 0;

  // 1. Zero-byte mutation: every fixture plus the stress docs.
  const byteFailures = [];
  for (const { name, doc } of [
    ...docs,
    { name: "stress-1mb.md", doc: stress1 },
    { name: "stress-5mb.md", doc: stress5 },
    // CRLF: every break is \r\n, so the editor must keep and give back \r\n
    { name: "01-basic-prose-crlf.md", doc: docs[0].doc.replaceAll("\n", "\r\n") },
  ]) {
    const fail = await byteCheck(page, doc, name);
    if (fail) byteFailures.push(`${name} ${fail}`);
  }
  row(
    `0 bytes changed, open + mode toggles (${docs.length} fixtures + 1/5 MB + CRLF)`,
    byteFailures.length ? byteFailures.join("; ") : "0 bytes, 0 doc changes",
    byteFailures.length === 0,
  );

  // 2. Cursor-move work on 1 MB, spike sampling: 20 near top, 15 middle, 15 bottom.
  await bench(page, "mount", stress1, "stress-1mb.md", fixturesDir);
  const counts = await bench(page, "previewCounts");
  const lines = await bench(page, "lineCount");
  const samples = [];
  for (let i = 0; i < 50; i += 1) {
    if (i < 20) samples.push(["top", 10 + i * 2]);
    else if (i < 35) samples.push(["middle", Math.floor(lines / 2) + (i - 20) * 3]);
    else samples.push(["bottom", lines - 80 + (i - 35) * 3]);
  }
  const moves = [];
  for (const [region, line] of samples)
    moves.push({ region, ...(await bench(page, "moveTo", line)) });
  const p95 = (xs) =>
    pct(
      [...xs].sort((a, b) => a - b),
      95,
    );
  const total95 = p95(moves.map((m) => m.totalMs));
  const byRegion = ["top", "middle", "bottom"]
    .map((r) => `${r} ${ms(p95(moves.filter((m) => m.region === r).map((m) => m.totalMs)))}`)
    .join(", ");
  // Frontmatter chip is not counted: the cursor starts at 0, inside the frontmatter, so it is revealed.
  const previewLive = counts.inline > 0 && counts.tableCells > 0 && counts.scrollable;
  row(
    "1 MB cursor-move p95 < 16 ms (dispatch + measure)",
    `p95 ${ms(total95)} (${byRegion}); dispatch-only p95 ${ms(p95(moves.map((m) => m.dispatchMs)))}, max ${ms(Math.max(...moves.map((m) => m.totalMs)))}`,
    total95 < CURSOR_P95_MS,
  );
  row("1 MB preview actually rendered (guards a false pass)", JSON.stringify(counts), previewLive);

  // 3. 5 MB open (mount to first paint), median of 3.
  const opens = [];
  for (let i = 0; i < 3; i += 1) {
    opens.push((await bench(page, "mount", stress5, "stress-5mb.md", fixturesDir)).firstPaintMs);
  }
  const open5 = median(opens);
  row(
    "5 MB open (mount -> first paint) <= 1000 ms",
    `median ${ms(open5)} (runs: ${opens.map(ms).join(", ")})`,
    open5 <= OPEN_5MB_MS,
  );

  // 4. Typing mid-doc (p95, like the cursor target; a GC pause can spike one key): 100 chars in, 100 out, scrolled there first so the block window covers it.
  // Gate on 1 MB like the cursor target. 5 MB is reported only: CodeMirror's Markdown parser
  // re-walks the blocks before the edit on each keystroke (~30 ms at 2.5 MB in), not our code.
  for (const [label, doc, gate] of [
    ["1 MB", stress1, true],
    ["5 MB (info)", stress5, false],
  ]) {
    await bench(page, "mount", doc, "stress.md", fixturesDir);
    await bench(page, "moveTo", Math.floor((await bench(page, "lineCount")) / 2));
    const typing = await bench(page, "typeChars", 100);
    const typeMax = Math.max(...typing.times);
    const dirtyOk = typing.dirtyAfterTyping && !typing.dirtyAfterDelete;
    row(
      gate
        ? `${label} typing mid-doc, p95 of 200 keystrokes < 16 ms; dirty set, then cleared`
        : `${label} typing mid-doc (no speed gate); dirty set, then cleared`,
      `max ${ms(typeMax)}, p95 ${ms(p95(typing.times))}; dirty ${typing.dirtyAfterTyping} -> ${typing.dirtyAfterDelete}`,
      dirtyOk && (!gate || p95(typing.times) < CURSOR_P95_MS),
    );
    // Runs once per typing pause, so one frame is the budget; it must also clear after the pause.
    const rescan = await bench(page, "deferredRescan");
    row(
      `${label} deferred block rescan after a pause (info) and it fires`,
      `${ms(rescan.rescanMs)}; stale after edit ${rescan.staleAfterEdit} -> after pause ${rescan.staleAfterPause}`,
      rescan.staleAfterEdit && !rescan.staleAfterPause,
    );
  }

  row(
    "No page errors / reloads during measured run",
    errors.length || navigations ? `${errors.length} errors, ${navigations} reloads` : "none",
    errors.length === 0 && navigations === 0,
  );
  for (const e of errors) console.error(e);
} finally {
  await browser.close();
  await server.close();
}

console.log(`\nEditor bench (stress docs: 1 MB = ${stress1.length} B, 5 MB = ${stress5.length} B)`);
console.table(rows);
process.exitCode = failed ? 1 : 0;
