import { describe, expect, it } from "vitest";
import {
  isPackagedElectronBundle,
  resolveShellAppVersion,
  resolveShellDistribution,
} from "../src/runtime-info.ts";

describe("runtime-info", () => {
  it("treats Arch system Electron git checkout as unpackaged development and avoids 0.0", () => {
    const packagedBundle = isPackagedElectronBundle({
      appIsPackaged: true,
      defaultApp: true,
    });
    expect(packagedBundle).toBe(false);
    expect(
      resolveShellAppVersion({
        packagedBundle,
        electronAppVersion: "0.0",
        bundledVersion: "0.2.0-dev.0.gdff2033.dirty",
      }),
    ).toBe("0.2.0-dev.0.gdff2033.dirty");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "linux",
        env: {},
        dirName: "/home/u/Projects/inkshine/packages/shell/dist",
      }),
    ).toBe("development");
  });

  it("reports Arch PKGBUILD system Electron install as packaged with bundled version", () => {
    const packagedBundle = isPackagedElectronBundle({
      appIsPackaged: true,
      defaultApp: true,
    });
    expect(packagedBundle).toBe(false);
    expect(
      resolveShellAppVersion({
        packagedBundle,
        electronAppVersion: "0.0",
        bundledVersion: "0.2.0",
      }),
    ).toBe("0.2.0");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "linux",
        env: {},
        dirName: "/usr/lib/inkshine/shell/dist",
      }),
    ).toBe("packaged");
  });

  it("handles Linux AppImage, deb, macOS, and Windows NSIS/Portable packaged bundles", () => {
    const packagedBundle = isPackagedElectronBundle({
      appIsPackaged: true,
      defaultApp: undefined,
    });
    expect(packagedBundle).toBe(true);
    expect(
      resolveShellAppVersion({
        packagedBundle,
        electronAppVersion: "0.2.0-dev.0.gdff2033.dirty",
        bundledVersion: "0.2.0",
      }),
    ).toBe("0.2.0-dev.0.gdff2033.dirty");
    expect(
      resolveShellAppVersion({
        packagedBundle,
        electronAppVersion: "0.0",
        bundledVersion: "0.2.0",
      }),
    ).toBe("0.2.0");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "linux",
        env: { APPIMAGE: "/opt/Inkshine.AppImage" },
        dirName: "/tmp/.mount_Inkshine/resources/app.asar/shell/dist",
      }),
    ).toBe("appimage");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "linux",
        env: {},
        dirName: "/opt/Inkshine/resources/app.asar/shell/dist",
      }),
    ).toBe("packaged");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "darwin",
        env: {},
        dirName: "/Applications/Inkshine.app/Contents/Resources/app.asar/shell/dist",
      }),
    ).toBe("packaged");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "win32",
        env: { PORTABLE_EXECUTABLE_FILE: "D:\\Tools\\Inkshine.exe" },
        dirName: "C:\\Temp\\app.asar\\shell\\dist",
      }),
    ).toBe("portable");
    expect(
      resolveShellDistribution({
        packagedBundle,
        platform: "win32",
        env: {},
        dirName: "C:\\Program Files\\Inkshine\\resources\\app.asar\\shell\\dist",
      }),
    ).toBe("packaged");
  });
});
