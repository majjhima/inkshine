import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SHIM_MARKER_POSIX,
  SHIM_MARKER_WIN,
  renderPosixHostShim,
  renderWindowsHostShim,
  resolveBundledHostScriptPath,
  resolveRemoteHostShimPath,
  syncRemoteHostShim,
} from "../src/remote-host-shim.ts";

const execFileAsync = promisify(execFile);

describe("remote-host-shim", () => {
  let tmpBase = "";

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-shim-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it("isolates shim directory when test XDG env vars are set and respects INKSHINE_SHIM_DIR", () => {
    const dirs = {
      config: path.join(tmpBase, "cfg"),
      data: path.join(tmpBase, "data"),
      cache: path.join(tmpBase, "cache"),
    };
    const fakeHome = path.join(tmpBase, "home");

    expect(
      resolveRemoteHostShimPath({
        platform: "linux",
        homeDir: fakeHome,
        dirs,
        env: {},
      }),
    ).toBe(path.join(fakeHome, ".local", "bin", "inkshine-host"));

    expect(
      resolveRemoteHostShimPath({
        platform: "linux",
        homeDir: fakeHome,
        dirs,
        env: { INKSHINE_CONFIG_DIR: dirs.config },
      }),
    ).toBe(path.join(dirs.data, "bin", "inkshine-host"));

    expect(
      resolveRemoteHostShimPath({
        platform: "win32",
        homeDir: "C:\\Users\\Alice",
        dirs,
        env: { INKSHINE_SHIM_DIR: path.join(tmpBase, "custom-bin") },
      }),
    ).toBe(path.join(tmpBase, "custom-bin", "inkshine-host.cmd"));
  });

  it("prefers unpacked app.asar host bundle when present", async () => {
    const resDir = path.join(tmpBase, "resources");
    const asarDist = path.join(resDir, "app.asar", "shell", "dist");
    const unpackedHost = path.join(resDir, "app.asar.unpacked", "host", "inkshine-host.cjs");
    await fs.mkdir(asarDist, { recursive: true });
    await fs.mkdir(path.dirname(unpackedHost), { recursive: true });
    await fs.writeFile(unpackedHost, "// host", "utf8");

    expect(resolveBundledHostScriptPath(asarDist)).toBe(unpackedHost);
  });

  it("renders Linux AppImage, desktop POSIX, Windows NSIS, and Windows Portable shims", () => {
    const appImageShim = renderPosixHostShim({
      scriptPath: "/home/a b/.local/share/inkshine/host/inkshine-host.cjs",
      runtimePath: "/opt/Inkshine-0.1.0.AppImage",
      isAppImage: true,
    });
    expect(appImageShim).toContain(SHIM_MARKER_POSIX);
    expect(appImageShim).toContain("APPIMAGE_EXTRACT_AND_RUN=1");
    expect(appImageShim).toContain("command -v node");
    expect(appImageShim).toContain("'/home/a b/.local/share/inkshine/host/inkshine-host.cjs'");

    const macShim = renderPosixHostShim({
      scriptPath: "/Users/alice/Library/Application Support/inkshine/host/inkshine-host.cjs",
      runtimePath: "/Applications/Inkshine.app/Contents/MacOS/Inkshine",
      isAppImage: false,
    });
    expect(macShim).toContain("ELECTRON_RUN_AS_NODE=1");
    expect(macShim).toContain("'/Applications/Inkshine.app/Contents/MacOS/Inkshine'");

    const winNsisShim = renderWindowsHostShim({
      scriptPath: "C:\\Users\\alice\\AppData\\Local\\inkshine\\host\\inkshine-host.cjs",
      runtimePath: "C:\\Program Files\\Inkshine\\Inkshine.exe",
      isPortable: false,
    });
    expect(winNsisShim).toContain(SHIM_MARKER_WIN);
    expect(winNsisShim).toContain("\r\n");
    expect(winNsisShim.indexOf("INKSHINE_RUNTIME")).toBeLessThan(
      winNsisShim.lastIndexOf("where node"),
    );

    const winPortableShim = renderWindowsHostShim({
      scriptPath: "C:\\Users\\alice\\inkshine\\host\\inkshine-host.cjs",
      runtimePath: "D:\\Tools\\Inkshine-Portable.exe",
      isPortable: true,
    });
    expect(winPortableShim).toContain('"%INKSHINE_RUNTIME%" "%INKSHINE_HOST_SCRIPT%" %*');
    expect(winPortableShim.indexOf("where node")).toBeLessThan(
      winPortableShim.indexOf('if exist "%INKSHINE_RUNTIME%"'),
    );
  });

  it("installs, executes, and removes managed shim while leaving unmanaged files intact", async () => {
    const dirs = {
      config: path.join(tmpBase, "cfg"),
      data: path.join(tmpBase, "data"),
      cache: path.join(tmpBase, "cache"),
    };
    const bundledScript = path.join(tmpBase, "bundled", "inkshine-host.cjs");
    await fs.mkdir(path.dirname(bundledScript), { recursive: true });
    await fs.writeFile(
      bundledScript,
      "console.log(JSON.stringify({ runAsNode: process.env.ELECTRON_RUN_AS_NODE, args: process.argv.slice(2) }));\n",
      "utf8",
    );

    // Fake runtime script accepting argv and running target script with node
    const fakeRuntime = path.join(tmpBase, "fake inkshine");
    await fs.writeFile(fakeRuntime, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`, {
      mode: 0o755,
    });

    const enabled = syncRemoteHostShim({
      enabled: true,
      dirs,
      bundledHostScriptPath: bundledScript,
      execPath: fakeRuntime,
      platform: "linux",
      homeDir: tmpBase,
      env: { INKSHINE_CONFIG_DIR: dirs.config },
    });

    expect(enabled.installed).toBe(true);
    expect(enabled.shimPath).toBe(path.join(dirs.data, "bin", "inkshine-host"));
    expect(enabled.scriptPath).toBe(path.join(dirs.data, "host", "inkshine-host.cjs"));

    if (process.platform !== "win32") {
      const { stdout } = await execFileAsync(enabled.shimPath, ["--workspace", "hello world"]);
      const parsed = JSON.parse(stdout.trim()) as { runAsNode: string; args: string[] };
      expect(parsed.runAsNode).toBe("1");
      expect(parsed.args).toEqual(["--workspace", "hello world"]);
    }

    // Turning off removes the Inkshine-managed shim
    const disabled = syncRemoteHostShim({
      enabled: false,
      dirs,
      bundledHostScriptPath: bundledScript,
      execPath: fakeRuntime,
      platform: "linux",
      homeDir: tmpBase,
      env: { INKSHINE_CONFIG_DIR: dirs.config },
    });
    expect(disabled.installed).toBe(false);
    await expect(fs.stat(enabled.shimPath)).rejects.toThrow();

    // Turning off must NOT delete a user-created custom shim without our marker
    await fs.mkdir(path.dirname(enabled.shimPath), { recursive: true });
    await fs.writeFile(enabled.shimPath, "#!/bin/sh\necho custom\n", "utf8");
    syncRemoteHostShim({
      enabled: false,
      dirs,
      bundledHostScriptPath: bundledScript,
      execPath: fakeRuntime,
      platform: "linux",
      homeDir: tmpBase,
      env: { INKSHINE_CONFIG_DIR: dirs.config },
    });
    expect(await fs.readFile(enabled.shimPath, "utf8")).toContain("echo custom");

    if (process.platform === "win32") {
      const winEnabled = syncRemoteHostShim({
        enabled: true,
        dirs,
        bundledHostScriptPath: bundledScript,
        execPath: process.execPath,
        platform: "win32",
        homeDir: tmpBase,
        env: { INKSHINE_CONFIG_DIR: dirs.config },
      });
      expect(winEnabled.installed).toBe(true);
      expect(winEnabled.shimPath).toBe(path.join(dirs.data, "bin", "inkshine-host.cmd"));
      const { stdout: winStdout } = await execFileAsync("cmd.exe", [
        "/c",
        winEnabled.shimPath,
        "--workspace",
        "hello world",
      ]);
      const winParsed = JSON.parse(winStdout.trim()) as { runAsNode: string; args: string[] };
      expect(winParsed.args).toEqual(["--workspace", "hello world"]);

      const winDisabled = syncRemoteHostShim({
        enabled: false,
        dirs,
        bundledHostScriptPath: bundledScript,
        execPath: process.execPath,
        platform: "win32",
        homeDir: tmpBase,
        env: { INKSHINE_CONFIG_DIR: dirs.config },
      });
      expect(winDisabled.installed).toBe(false);
      await expect(fs.stat(winEnabled.shimPath)).rejects.toThrow();

      await fs.mkdir(path.dirname(winEnabled.shimPath), { recursive: true });
      await fs.writeFile(winEnabled.shimPath, "@echo off\r\necho custom\r\n", "utf8");
      syncRemoteHostShim({
        enabled: false,
        dirs,
        bundledHostScriptPath: bundledScript,
        execPath: process.execPath,
        platform: "win32",
        homeDir: tmpBase,
        env: { INKSHINE_CONFIG_DIR: dirs.config },
      });
      expect(await fs.readFile(winEnabled.shimPath, "utf8")).toContain("echo custom");
    }
  });
});
