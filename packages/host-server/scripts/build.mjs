import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, "..");

async function build() {
  const outfile = path.join(pkgDir, "dist", "inkshine-host.cjs");
  await esbuild.build({
    entryPoints: [path.join(pkgDir, "src", "cli.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    sourcemap: false,
    banner: {
      js: "#!/usr/bin/env node",
    },
  });
  fs.chmodSync(outfile, 0o755);
  console.log("Built @inkshine/host-server (packages/host-server/dist/inkshine-host.cjs)");
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
