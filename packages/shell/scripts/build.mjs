import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { resolveVersion } from "../../../scripts/resolve-version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shellDir = path.resolve(__dirname, "..");
const resolvedVersion = resolveVersion();
const appVersion = resolvedVersion.version;

async function build() {
  const distDir = path.join(shellDir, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(shellDir, "src", "main.ts")],
      outfile: path.join(distDir, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["electron", "cpu-features", "*.node"],
      sourcemap: true,
      define: {
        __INKSHINE_VERSION__: JSON.stringify(appVersion),
      },
    }),
    esbuild.build({
      entryPoints: [path.join(shellDir, "src", "preload.ts")],
      outfile: path.join(distDir, "preload.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["electron", "cpu-features", "*.node"],
      sourcemap: true,
    }),
  ]);
  fs.writeFileSync(
    path.join(distDir, "version.json"),
    `${JSON.stringify(resolvedVersion, null, 2)}\n`,
    "utf8",
  );
  console.log(`Built @inkshine/shell (dist/main.cjs, dist/preload.cjs, v${appVersion})`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
