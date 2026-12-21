import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLI_SHIM_MARKER_POSIX,
  DESKTOP_ENTRY_MARKER,
  formatDesktopExecArg,
  formatDesktopStringValue,
  hasExpectedManagedMode,
  renderAppImageDesktopEntry,
  syncDesktopIntegration,
} from "../src/desktop-integration.ts";

const execFileAsync = promisify(execFile);

describe("desktop-integration", () => {
  let tmpBase = "";

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-desktop-int-"));
  });

  afterEach(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it("formats Desktop Entry Exec arguments safely", () => {
    expect(formatDesktopExecArg("/home/alice/.local/bin/inkshine")).toBe(
      "/home/alice/.local/bin/inkshine",
    );
    expect(formatDesktopExecArg("/home/a b/Inkshine (v1).AppImage")).toBe(
      '"/home/a b/Inkshine (v1).AppImage"',
    );
    expect(formatDesktopExecArg('/opt/a"b/$c/100%.AppImage')).toBe(
      '"/opt/a\\"b/\\$c/100%%.AppImage"',
    );
  });

  it("escapes Desktop Entry string values and skips POSIX mode checks on win32", () => {
    const winAppImage = "C:\\Users\\Alice\\My Apps\\Inkshine-0.2.0.AppImage";
    expect(formatDesktopStringValue("/home/alice/Inkshine.AppImage")).toBe(
      "/home/alice/Inkshine.AppImage",
    );
    expect(formatDesktopStringValue(winAppImage)).toBe(
      "C:\\\\Users\\\\Alice\\\\My Apps\\\\Inkshine-0.2.0.AppImage",
    );

    const entry = renderAppImageDesktopEntry({
      execPath: "C:\\Users\\Alice\\bin\\inkshine",
      tryExecPath: winAppImage,
      appVersion: "0.2.0",
    });
    expect(entry).toContain(`TryExec=${formatDesktopStringValue(winAppImage)}`);

    expect(hasExpectedManagedMode(0o100666, 0o755, "win32")).toBe(true);
    expect(hasExpectedManagedMode(0o100666, 0o644, "win32")).toBe(true);
    expect(hasExpectedManagedMode(0o100755, 0o755, "linux")).toBe(true);
    expect(hasExpectedManagedMode(0o100644, 0o755, "linux")).toBe(false);
    expect(hasExpectedManagedMode(0o100644, 0o644, "darwin")).toBe(true);
  });

  it("installs CLI shims, icons, and desktop entry for Linux AppImage and is idempotent", async () => {
    const dirs = {
      config: path.join(tmpBase, "cfg"),
      data: path.join(tmpBase, "data"),
      cache: path.join(tmpBase, "cache"),
    };
    const assetsDir = path.join(tmpBase, "assets");
    await fs.mkdir(assetsDir, { recursive: true });
    await fs.writeFile(path.join(assetsDir, "inkshine.svg"), "<svg/>", "utf8");
    await fs.writeFile(path.join(assetsDir, "inkshine.png"), "png-bytes", "utf8");

    const appImagePath = path.join(tmpBase, "My Apps", "Inkshine-0.2.0.AppImage");
    const env = {
      APPIMAGE: appImagePath,
      INKSHINE_CONFIG_DIR: dirs.config,
      INKSHINE_DATA_DIR: dirs.data,
    };

    const first = syncDesktopIntegration({
      isPackaged: true,
      appVersion: "0.2.0",
      dirs,
      assetsDir,
      execPath: "/tmp/.mount_Inkshine/inkshine",
      platform: "linux",
      homeDir: tmpBase,
      env,
      refreshDesktopCaches: false,
    });

    const binDir = path.join(dirs.data, "bin");
    const inkshineCli = path.join(binDir, "inkshine");
    const isCli = path.join(binDir, "is");
    const desktopPath = path.join(dirs.data, "xdg", "applications", "inkshine.desktop");
    const svgDest = path.join(
      dirs.data,
      "xdg",
      "icons",
      "hicolor",
      "scalable",
      "apps",
      "inkshine.svg",
    );
    const pngDest = path.join(
      dirs.data,
      "xdg",
      "icons",
      "hicolor",
      "512x512",
      "apps",
      "inkshine.png",
    );

    expect(first.active).toBe(true);
    expect(first.cliOutcomes[inkshineCli]).toBe("written");
    expect(first.cliOutcomes[isCli]).toBe("written");
    expect(first.desktopEntryPath).toBe(desktopPath);
    expect(first.desktopEntryOutcome).toBe("written");
    expect(first.iconOutcomes[svgDest]).toBe("written");
    expect(first.iconOutcomes[pngDest]).toBe("written");

    const cliContent = await fs.readFile(inkshineCli, "utf8");
    expect(cliContent).toContain(CLI_SHIM_MARKER_POSIX);
    expect(cliContent).toContain(`'${appImagePath}'`);
    expect(await fs.readFile(isCli, "utf8")).toBe(cliContent);

    if (process.platform !== "win32") {
      expect((await fs.stat(inkshineCli)).mode & 0o777).toBe(0o755);
      expect((await fs.stat(isCli)).mode & 0o777).toBe(0o755);
    }

    const desktopContent = await fs.readFile(desktopPath, "utf8");
    expect(desktopContent).toContain(DESKTOP_ENTRY_MARKER);
    expect(desktopContent).toContain(`Exec=${formatDesktopExecArg(inkshineCli)} %F`);
    expect(desktopContent).toContain(`TryExec=${formatDesktopStringValue(appImagePath)}`);
    expect(desktopContent).toContain("X-AppImage-Version=0.2.0");

    // Re-running with identical inputs makes no writes
    const second = syncDesktopIntegration({
      isPackaged: true,
      appVersion: "0.2.0",
      dirs,
      assetsDir,
      execPath: "/tmp/.mount_Inkshine/inkshine",
      platform: "linux",
      homeDir: tmpBase,
      env,
      refreshDesktopCaches: false,
    });
    expect(second.cliOutcomes[inkshineCli]).toBe("unchanged");
    expect(second.cliOutcomes[isCli]).toBe("unchanged");
    expect(second.desktopEntryOutcome).toBe("unchanged");
    expect(second.iconOutcomes[svgDest]).toBe("unchanged");
    expect(second.iconOutcomes[pngDest]).toBe("unchanged");

    // Moving to a newer AppImage updates managed shims and desktop entry
    const nextAppImagePath = path.join(tmpBase, "My Apps", "Inkshine-0.3.0.AppImage");
    const third = syncDesktopIntegration({
      isPackaged: true,
      appVersion: "0.3.0",
      dirs,
      assetsDir,
      execPath: "/tmp/.mount_Inkshine/inkshine",
      platform: "linux",
      homeDir: tmpBase,
      env: { ...env, APPIMAGE: nextAppImagePath },
      refreshDesktopCaches: false,
    });
    expect(third.cliOutcomes[inkshineCli]).toBe("updated");
    expect(third.cliOutcomes[isCli]).toBe("updated");
    expect(third.desktopEntryOutcome).toBe("updated");
    expect(await fs.readFile(desktopPath, "utf8")).toContain("X-AppImage-Version=0.3.0");
    expect(await fs.readFile(desktopPath, "utf8")).toContain(
      `TryExec=${formatDesktopStringValue(nextAppImagePath)}`,
    );
  });

  it("refuses to overwrite unmanaged pre-existing shims or desktop files", async () => {
    const dirs = {
      config: path.join(tmpBase, "cfg"),
      data: path.join(tmpBase, "data"),
      cache: path.join(tmpBase, "cache"),
    };
    const assetsDir = path.join(tmpBase, "assets");
    const binDir = path.join(dirs.data, "bin");
    const desktopDir = path.join(dirs.data, "xdg", "applications");
    await fs.mkdir(assetsDir, { recursive: true });
    await fs.mkdir(binDir, { recursive: true });
    await fs.mkdir(desktopDir, { recursive: true });

    const customIs = path.join(binDir, "is");
    const customDesktop = path.join(desktopDir, "inkshine.desktop");
    await fs.writeFile(customIs, "#!/bin/sh\necho user-is\n", { mode: 0o755 });
    await fs.writeFile(customDesktop, "[Desktop Entry]\nName=Custom\n", "utf8");

    const res = syncDesktopIntegration({
      isPackaged: true,
      appVersion: "0.2.0",
      dirs,
      assetsDir,
      execPath: "/tmp/.mount_Inkshine/inkshine",
      platform: "linux",
      homeDir: tmpBase,
      env: {
        APPIMAGE: path.join(tmpBase, "Inkshine.AppImage"),
        INKSHINE_CONFIG_DIR: dirs.config,
        INKSHINE_DATA_DIR: dirs.data,
      },
      refreshDesktopCaches: false,
    });

    expect(res.cliOutcomes[path.join(binDir, "inkshine")]).toBe("written");
    expect(res.cliOutcomes[customIs]).toBe("skipped-unmanaged");
    expect(res.desktopEntryOutcome).toBe("skipped-unmanaged");
    expect(await fs.readFile(customIs, "utf8")).toContain("user-is");
    expect(await fs.readFile(customDesktop, "utf8")).toContain("Name=Custom");
  });

  it("executes generated POSIX CLI shims correctly for flags, --, spaces, and ELECTRON_RUN_AS_NODE", async () => {
    if (process.platform === "win32") return;

    const dirs = {
      config: path.join(tmpBase, "cfg"),
      data: path.join(tmpBase, "data"),
      cache: path.join(tmpBase, "cache"),
    };
    const assetsDir = path.join(tmpBase, "assets");
    const appDir = path.join(tmpBase, "dir with spaces");
    await fs.mkdir(assetsDir, { recursive: true });
    await fs.mkdir(appDir, { recursive: true });

    const captureFile = path.join(tmpBase, "captured.json");
    const fakeAppImage = path.join(appDir, "Inkshine 1.2.3.AppImage");
    await fs.writeFile(
      fakeAppImage,
      [
        "#!/bin/sh",
        `node -e 'const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, args: process.argv.slice(1)}));' -- "$@"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );

    const res = syncDesktopIntegration({
      isPackaged: true,
      appVersion: "1.2.3",
      runtimeInfo: {
        appVersion: "1.2.3",
        distribution: "appimage",
        electronVersion: "44.12.2",
        chromiumVersion: "152.0.7977.169",
        nodeVersion: "24.23.0",
      },
      dirs,
      assetsDir,
      execPath: "/tmp/.mount_Inkshine/inkshine",
      platform: "linux",
      homeDir: tmpBase,
      env: {
        APPIMAGE: fakeAppImage,
        INKSHINE_CONFIG_DIR: dirs.config,
        INKSHINE_DATA_DIR: dirs.data,
      },
      refreshDesktopCaches: false,
    });

    const [inkshineCli, isCli] = res.cliPaths;
    expect(inkshineCli && isCli).toBeTruthy();
    if (!inkshineCli || !isCli) return;

    const help = await execFileAsync(inkshineCli, ["--help"]);
    expect(help.stdout).toContain("Usage: inkshine [options]");

    const expectedVersionOutput = [
      "Inkshine v1.2.3",
      "Platform: Linux (AppImage)",
      "Runtime: Electron 44.12.2 · Chromium 152.0.7977.169 · Node 24.23.0",
      "License: MIT",
      "Copyright: Copyright © 2026 Matthew S. Moore",
    ].join("\n");

    const ver = await execFileAsync(isCli, ["-v"]);
    expect(ver.stdout.trim()).toBe(expectedVersionOutput);

    const verLong = await execFileAsync(inkshineCli, ["--version"]);
    expect(verLong.stdout.trim()).toBe(expectedVersionOutput);

    await expect(execFileAsync(isCli, ["--unknown"])).rejects.toMatchObject({
      code: 2,
      stderr: expect.stringContaining("unknown option '--unknown'"),
    });

    // Cold start strips ELECTRON_RUN_AS_NODE and preserves arguments after `--`
    await execFileAsync(isCli, ["a.md", "--", "-weird.md", "--help"], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        INKSHINE_SOCKET_PATH: path.join(tmpBase, "nonexistent.sock"),
      },
    });

    let captured: { runAsNode: string | null; args: string[] } | null = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        captured = JSON.parse(await fs.readFile(captureFile, "utf8")) as {
          runAsNode: string | null;
          args: string[];
        };
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    expect(captured).toEqual({
      runAsNode: null,
      args: ["--", "a.md", "-weird.md", "--help"],
    });
  });

  it("installs CLI shims only on packaged macOS and skips unpackaged/non-AppImage/disabled launches", async () => {
    const dirs = {
      config: path.join(tmpBase, "cfg"),
      data: path.join(tmpBase, "data"),
      cache: path.join(tmpBase, "cache"),
    };
    const assetsDir = path.join(tmpBase, "assets");
    await fs.mkdir(assetsDir, { recursive: true });
    const baseEnv = {
      INKSHINE_CONFIG_DIR: dirs.config,
      INKSHINE_DATA_DIR: dirs.data,
    };

    const macRes = syncDesktopIntegration({
      isPackaged: true,
      appVersion: "0.2.0",
      dirs,
      assetsDir,
      execPath: "/Applications/Inkshine.app/Contents/MacOS/Inkshine",
      platform: "darwin",
      homeDir: tmpBase,
      env: baseEnv,
      refreshDesktopCaches: false,
    });
    expect(macRes.active).toBe(true);
    expect(macRes.desktopEntryPath).toBeNull();
    expect(macRes.cliPaths).toHaveLength(2);
    expect(await fs.readFile(macRes.cliPaths[0] ?? "", "utf8")).toContain(
      "/Applications/Inkshine.app/Contents/MacOS/Inkshine",
    );

    expect(
      syncDesktopIntegration({
        isPackaged: false,
        appVersion: "0.2.0",
        dirs,
        assetsDir,
        execPath: "/usr/bin/electron",
        platform: "linux",
        homeDir: tmpBase,
        env: { ...baseEnv, APPIMAGE: "/opt/Inkshine.AppImage" },
      }).active,
    ).toBe(false);

    expect(
      syncDesktopIntegration({
        isPackaged: true,
        appVersion: "0.2.0",
        dirs,
        assetsDir,
        execPath: "/opt/Inkshine/inkshine",
        platform: "linux",
        homeDir: tmpBase,
        env: baseEnv,
      }).active,
    ).toBe(false);

    expect(
      syncDesktopIntegration({
        isPackaged: true,
        appVersion: "0.2.0",
        dirs,
        assetsDir,
        execPath: "/tmp/.mount/inkshine",
        platform: "linux",
        homeDir: tmpBase,
        env: {
          ...baseEnv,
          APPIMAGE: "/opt/Inkshine.AppImage",
          INKSHINE_DISABLE_DESKTOP_INTEGRATION: "1",
        },
      }).active,
    ).toBe(false);
  });
});
