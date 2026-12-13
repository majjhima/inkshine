import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(abs));
    } else if (/\.(ts|svelte|js|mjs)$/.test(entry.name)) {
      results.push(abs);
    }
  }
  return results;
}

describe("Remote-web & mobile architectural boundaries", () => {
  const browserPurePackages = ["contracts", "editor-core", "ui"];
  const forbiddenImport =
    /(?:from\s+["'](?:node:|electron|@inkshine\/workspace-fs|@inkshine\/shell|@inkshine\/host-server)|require\(\s*["'](?:node:|electron))/;

  for (const pkg of browserPurePackages) {
    it(`packages/${pkg}/src contains zero Node.js or Electron imports`, () => {
      const files = collectSourceFiles(path.join(repoRoot, "packages", pkg, "src"));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        expect(
          text,
          `Forbidden desktop/Node import in ${path.relative(repoRoot, file)}`,
        ).not.toMatch(forbiddenImport);
      }
    });
  }
});
