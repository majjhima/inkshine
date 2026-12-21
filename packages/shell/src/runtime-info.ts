import type { AppRuntimeInfo } from "@inkshine/contracts";

/**
 * Arch Linux's `/usr/bin/electron` wrapper exports `ELECTRON_FORCE_IS_PACKAGED=true`,
 * which makes `app.isPackaged` true even when launched with a script path (where Electron
 * still sets `process.defaultApp = true`). Treat only true bundled apps as packaged.
 */
export function isPackagedElectronBundle(options: {
  readonly appIsPackaged?: boolean;
  readonly defaultApp?: boolean;
}): boolean {
  return Boolean(options.appIsPackaged) && !options.defaultApp;
}

export function resolveShellAppVersion(options: {
  readonly packagedBundle: boolean;
  readonly electronAppVersion?: string;
  readonly bundledVersion?: string;
}): string {
  if (
    options.packagedBundle &&
    typeof options.electronAppVersion === "string" &&
    options.electronAppVersion &&
    options.electronAppVersion !== "0.0"
  ) {
    return options.electronAppVersion;
  }
  const bundled = options.bundledVersion?.trim();
  return bundled || "0.0.0-dev";
}

export function resolveShellDistribution(options: {
  readonly packagedBundle: boolean;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly dirName: string;
}): AppRuntimeInfo["distribution"] {
  if (!options.packagedBundle) {
    return options.dirName.startsWith("/usr/lib/inkshine") ? "packaged" : "development";
  }
  if (options.platform === "linux" && options.env.APPIMAGE?.trim()) {
    return "appimage";
  }
  if (options.platform === "win32" && options.env.PORTABLE_EXECUTABLE_FILE?.trim()) {
    return "portable";
  }
  return "packaged";
}
