import { describe, expect, it } from "vitest";
import { ALL_FILE_ICONS, resolveFileIcon } from "../src/lib/file-icons.ts";

describe("built-in sidebar file icons", () => {
  it("resolves directories, web, systems, functional, data, and media files", () => {
    expect(resolveFileIcon("packages", "directory", false).id).toBe("folder");
    expect(resolveFileIcon("packages", "directory", true).id).toBe("folder-open");
    expect(resolveFileIcon("README.md", "file").id).toBe("readme");
    expect(resolveFileIcon("AGENTS.md", "file").id).toBe("readme");
    expect(resolveFileIcon("architecture.md", "file").id).toBe("markdown");
    expect(resolveFileIcon("paper.tex", "file").id).toBe("latex");
    expect(resolveFileIcon("fix.patch", "file").id).toBe("diff");
    expect(resolveFileIcon("App.svelte", "file").id).toBe("svelte");
    expect(resolveFileIcon("Card.vue", "file").id).toBe("vue");
    expect(resolveFileIcon("links.ts", "file").id).toBe("typescript");
    expect(resolveFileIcon("App.tsx", "file").id).toBe("react");
    expect(resolveFileIcon("build.mjs", "file").id).toBe("javascript");
    expect(resolveFileIcon("mod.wat", "file").id).toBe("wasm");
    expect(resolveFileIcon("main.py", "file").id).toBe("python");
    expect(resolveFileIcon("lib.rs", "file").id).toBe("rust");
    expect(resolveFileIcon("server.go", "file").id).toBe("go");
    expect(resolveFileIcon("core.cpp", "file").id).toBe("c-cpp");
    expect(resolveFileIcon("Program.cs", "file").id).toBe("csharp");
    expect(resolveFileIcon("Main.java", "file").id).toBe("java");
    expect(resolveFileIcon("App.kt", "file").id).toBe("kotlin");
    expect(resolveFileIcon("App.swift", "file").id).toBe("swift");
    expect(resolveFileIcon("index.php", "file").id).toBe("php");
    expect(resolveFileIcon("app.rb", "file").id).toBe("ruby");
    expect(resolveFileIcon("main.dart", "file").id).toBe("dart");
    expect(resolveFileIcon("init.lua", "file").id).toBe("lua");
    expect(resolveFileIcon("Main.hs", "file").id).toBe("haskell");
    expect(resolveFileIcon("core.clj", "file").id).toBe("clojure");
    expect(resolveFileIcon("model.jl", "file").id).toBe("julia");
    expect(resolveFileIcon("stats.R", "file").id).toBe("r-lang");
    expect(resolveFileIcon("api.proto", "file").id).toBe("proto");
    expect(resolveFileIcon("CMakeLists.txt", "file").id).toBe("cmake");
    expect(resolveFileIcon("file-icons.test.ts", "file").id).toBe("test");
    expect(resolveFileIcon("e2e-electron.mjs", "file").id).toBe("test");
    expect(resolveFileIcon("package.json", "file").id).toBe("package");
    expect(resolveFileIcon("pnpm-lock.yaml", "file").id).toBe("lock");
    expect(resolveFileIcon("tsconfig.base.json", "file").id).toBe("config");
    expect(resolveFileIcon("biome.json", "file").id).toBe("config");
    expect(resolveFileIcon("colors.toml", "file").id).toBe("toml");
    expect(resolveFileIcon(".gitignore", "file").id).toBe("git");
    expect(resolveFileIcon(".env.local", "file").id).toBe("env");
    expect(resolveFileIcon("Dockerfile", "file").id).toBe("docker");
    expect(resolveFileIcon("logo.svg", "file").id).toBe("svg");
    expect(resolveFileIcon("preview.png", "file").id).toBe("image");
    expect(resolveFileIcon("unknown.xyz", "file").id).toBe("file");
  });

  it("provides valid non-empty vector primitives and dark/light colors for every icon spec", () => {
    expect(ALL_FILE_ICONS.length).toBe(49);
    for (const spec of ALL_FILE_ICONS) {
      expect(spec.shapes.length).toBeGreaterThan(0);
      expect(spec.darkColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(spec.lightColor).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
