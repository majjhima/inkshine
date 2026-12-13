import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type AppError, type Result, err, ok } from "@inkshine/contracts";
import envPaths from "env-paths";

export interface AppDirectories {
  readonly config: string;
  readonly data: string;
  readonly cache: string;
}

/**
 * Resolves central XDG/OS directories. Tests override via INKSHINE_*_DIR env vars
 * so live user configuration is never touched.
 */
export function resolveAppDirectories(env: NodeJS.ProcessEnv = process.env): AppDirectories {
  const defaults = envPaths("inkshine", { suffix: "" });
  return {
    config: env.INKSHINE_CONFIG_DIR || defaults.config,
    data: env.INKSHINE_DATA_DIR || defaults.data,
    cache: env.INKSHINE_CACHE_DIR || defaults.cache,
  };
}

/**
 * Resolves symlinks for `targetPath`, or for its closest existing ancestor if the leaf does not exist yet.
 */
export function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fsSync.realpathSync(resolved);
  } catch {
    let parent = path.dirname(resolved);
    const tail: string[] = [path.basename(resolved)];
    while (true) {
      try {
        const realParent = fsSync.realpathSync(parent);
        return path.join(realParent, ...tail.reverse());
      } catch {
        const nextParent = path.dirname(parent);
        if (nextParent === parent) return resolved;
        tail.push(path.basename(parent));
        parent = nextParent;
      }
    }
  }
}

/**
 * Checks whether a `path.relative(root, target)` value stays inside `root` without escaping.
 */
export function isSubpath(rel: string): boolean {
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Confines a target path inside `rootDir`, preventing `..` traversal and symlink escape.
 */
export async function confinePath(
  rootDir: string,
  targetPath: string,
  options?: { readonly disallowRoot?: boolean },
): Promise<Result<string, AppError>> {
  try {
    const resolvedRoot = await fs.realpath(rootDir);
    const candidate = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(resolvedRoot, targetPath);

    let effectiveTarget = candidate;
    try {
      effectiveTarget = await fs.realpath(candidate);
    } catch {
      // Target does not exist yet (e.g. create/rename destination): resolve its closest existing ancestor
      let parent = path.dirname(candidate);
      const tail: string[] = [path.basename(candidate)];
      while (true) {
        try {
          const realParent = await fs.realpath(parent);
          effectiveTarget = path.join(realParent, ...tail.reverse());
          break;
        } catch {
          const nextParent = path.dirname(parent);
          if (nextParent === parent) break;
          tail.push(path.basename(parent));
          parent = nextParent;
        }
      }
    }

    const rel = path.relative(resolvedRoot, effectiveTarget);
    if (!isSubpath(rel) || (options?.disallowRoot === true && rel === "")) {
      return err({ _tag: "PathEscapeError", path: targetPath, root: rootDir });
    }
    return ok(effectiveTarget);
  } catch (cause) {
    return err({ _tag: "IoError", path: targetPath, cause: String(cause) });
  }
}
