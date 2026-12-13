/**
 * Browser-pure path normalization and comparison helpers for UI tab, diff, and event matching.
 */
export function normalizePath(rawPath: string): string {
  const slashed = rawPath.replace(/\\/g, "/");
  if (!slashed) return "";
  const driveMatch = /^([A-Za-z]:)(\/|$)/.exec(slashed);
  let prefix = "";
  let rest = slashed;
  if (driveMatch) {
    prefix = `${driveMatch[1]}/`;
    rest = slashed.slice(driveMatch[0].length);
  } else if (slashed.startsWith("/")) {
    prefix = "/";
    rest = slashed.slice(1);
  }

  const parts: string[] = [];
  for (const seg of rest.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") {
        parts.pop();
      } else if (!prefix) {
        parts.push("..");
      }
    } else {
      parts.push(seg);
    }
  }

  if (parts.length === 0) return prefix || ".";
  return `${prefix}${parts.join("/")}`;
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normalizePath(a) === normalizePath(b);
}

export function matchesWorkspaceFile(
  workspaceRoot: string | null,
  relOrAbsPath: string,
  eventFilePath: string,
): boolean {
  if (!relOrAbsPath || !eventFilePath) return false;
  if (samePath(relOrAbsPath, eventFilePath)) return true;
  if (workspaceRoot && !/^[\\/]/.test(relOrAbsPath) && !/^[A-Za-z]:[\\/]/.test(relOrAbsPath)) {
    return samePath(`${workspaceRoot.replace(/[\\/]+$/, "")}/${relOrAbsPath}`, eventFilePath);
  }
  return false;
}
