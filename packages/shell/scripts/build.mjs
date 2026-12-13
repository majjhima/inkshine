import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shellDir = path.resolve(__dirname, "..");

async function build() {
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(shellDir, "src", "main.ts")],
      outfile: path.join(shellDir, "dist", "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["electron", "cpu-features", "*.node"],
      sourcemap: true,
    }),
    esbuild.build({
      entryPoints: [path.join(shellDir, "src", "preload.ts")],
      outfile: path.join(shellDir, "dist", "preload.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["electron", "cpu-features", "*.node"],
      sourcemap: true,
    }),
  ]);
  console.log("Built @inkshine/shell (dist/main.cjs, dist/preload.cjs)");
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
