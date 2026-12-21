import * as path from "node:path";

export interface ClassifiedCliFile {
  readonly filePath: string;
  readonly rawFilePath: string;
}

export interface FindClosestWorkspaceOptions {
  readonly platform?: NodeJS.Platform;
  readonly exists?: (root: string) => boolean;
  readonly rawFilePath?: string;
}

export interface PlanCliFileTargetsInput {
  readonly files: readonly ClassifiedCliFile[];
  readonly openWorkspaceRoots: readonly string[];
  readonly knownWorkspaceRoots: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly exists?: (root: string) => boolean;
}

export interface CliOpenTargetPlan {
  readonly openWindowFiles: Map<string, string[]>;
  readonly knownWorkspaceFiles: Map<string, string[]>;
  readonly orphanDirFiles: Map<string, string[]>;
}

export interface ResolvedMissingCliFile {
  readonly filePath: string;
  readonly workspaceRoot: string;
  readonly isNewWorkspace: boolean;
  readonly isOpenWorkspace: boolean;
}

export interface MissingCliFileTarget {
  readonly filePath: string;
  readonly workspaceRoot: string;
  readonly isNewWorkspace: boolean;
}

export interface PlanMissingCliFileInput {
  readonly files: readonly ClassifiedCliFile[];
  readonly openWorkspaceRoots: readonly string[];
  readonly knownWorkspaceRoots: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly exists?: (root: string) => boolean;
}

export interface MissingCliFilePlan {
  readonly openWindowPrompts: Map<string, MissingCliFileTarget[]>;
  readonly pendingLaunchPrompts: Map<string, MissingCliFileTarget[]>;
}

interface PreparedCandidate {
  readonly root: string;
  readonly normRoot: string;
}

function getPathModule(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === "win32" ? path.win32 : path.posix;
}

function normalizePathForMatch(targetPath: string, platform: NodeJS.Platform): string {
  if (!targetPath) return "";
  const pMod = getPathModule(platform);
  const normalized = pMod.normalize(targetPath);
  const { root } = pMod.parse(normalized);
  let trimmed = normalized;
  while (trimmed.length > root.length && trimmed.endsWith(pMod.sep)) {
    trimmed = trimmed.slice(0, -1);
  }
  return platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

function isNormalizedWithinWorkspace(normFile: string, normRoot: string, sep: string): boolean {
  if (!normFile || !normRoot || normFile === normRoot) return false;
  if (normRoot.endsWith(sep)) {
    return normFile.length > normRoot.length && normFile.startsWith(normRoot);
  }
  return (
    normFile.length > normRoot.length + 1 &&
    normFile.startsWith(normRoot) &&
    normFile[normRoot.length] === sep
  );
}

function prepareCandidates(
  candidates: readonly string[],
  platform: NodeJS.Platform,
): PreparedCandidate[] {
  const seen = new Set<string>();
  const prepared: PreparedCandidate[] = [];
  for (const root of candidates) {
    const normRoot = normalizePathForMatch(root, platform);
    if (!normRoot || seen.has(normRoot)) continue;
    seen.add(normRoot);
    prepared.push({ root, normRoot });
  }
  return prepared;
}

function createMemoizedExists(
  exists?: (root: string) => boolean,
): ((candidate: PreparedCandidate) => boolean) | undefined {
  if (!exists) return undefined;
  const memo = new Map<string, boolean>();
  return (candidate) => {
    const cached = memo.get(candidate.normRoot);
    if (cached !== undefined) return cached;
    const result = exists(candidate.root);
    memo.set(candidate.normRoot, result);
    return result;
  };
}

function matchPreparedCandidates(
  targetPath: string,
  prepared: readonly PreparedCandidate[],
  platform: NodeJS.Platform,
  checkExists?: (candidate: PreparedCandidate) => boolean,
): PreparedCandidate | null {
  const normFile = normalizePathForMatch(targetPath, platform);
  if (!normFile) return null;
  const sep = getPathModule(platform).sep;

  const matches: PreparedCandidate[] = [];
  for (const candidate of prepared) {
    if (isNormalizedWithinWorkspace(normFile, candidate.normRoot, sep)) {
      matches.push(candidate);
    }
  }
  if (matches.length === 0) return null;

  matches.sort((a, b) => b.normRoot.length - a.normRoot.length);
  for (const candidate of matches) {
    if (!checkExists || checkExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

function appendToMap(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

/**
 * Checks whether `filePath` is strictly inside `workspaceRoot` using segment-boundary matching.
 */
export function isPathWithinWorkspace(
  filePath: string,
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!filePath || !workspaceRoot) return false;
  const normFile = normalizePathForMatch(filePath, platform);
  const normRoot = normalizePathForMatch(workspaceRoot, platform);
  return isNormalizedWithinWorkspace(normFile, normRoot, getPathModule(platform).sep);
}

/**
 * Finds the deepest existing candidate workspace root containing `filePath` (falling back to
 * `options.rawFilePath` for symlinked paths) without scanning the filesystem.
 */
export function findClosestWorkspaceRoot(
  filePath: string,
  candidates: readonly string[],
  options?: FindClosestWorkspaceOptions,
): string | null {
  const platform = options?.platform ?? process.platform;
  const prepared = prepareCandidates(candidates, platform);
  const checkExists = createMemoizedExists(options?.exists);

  const direct = matchPreparedCandidates(filePath, prepared, platform, checkExists);
  if (direct) return direct.root;

  if (
    options?.rawFilePath &&
    normalizePathForMatch(options.rawFilePath, platform) !==
      normalizePathForMatch(filePath, platform)
  ) {
    const rawMatch = matchPreparedCandidates(options.rawFilePath, prepared, platform, checkExists);
    if (rawMatch) return rawMatch.root;
  }

  return null;
}

/**
 * Groups CLI file targets into currently open windows, closed known workspaces, and orphan
 * directories (consolidating nested orphan directories into their shallowest sibling root).
 */
export function planCliFileTargets(input: PlanCliFileTargetsInput): CliOpenTargetPlan {
  const platform = input.platform ?? process.platform;
  const pMod = getPathModule(platform);
  const sep = pMod.sep;

  const openRootByNorm = new Map<string, string>();
  for (const root of input.openWorkspaceRoots) {
    const normRoot = normalizePathForMatch(root, platform);
    if (normRoot && !openRootByNorm.has(normRoot)) {
      openRootByNorm.set(normRoot, root);
    }
  }

  const prepared = prepareCandidates(
    [...input.openWorkspaceRoots, ...input.knownWorkspaceRoots],
    platform,
  );
  const checkExists = createMemoizedExists(input.exists);

  const openWindowFiles = new Map<string, string[]>();
  const knownWorkspaceFiles = new Map<string, string[]>();
  const orphanDirFiles = new Map<string, string[]>();
  const orphans: Array<{ filePath: string; normFile: string; dir: string; normDir: string }> = [];

  for (const file of input.files) {
    let matched = matchPreparedCandidates(file.filePath, prepared, platform, checkExists);
    if (
      !matched &&
      file.rawFilePath &&
      normalizePathForMatch(file.rawFilePath, platform) !==
        normalizePathForMatch(file.filePath, platform)
    ) {
      matched = matchPreparedCandidates(file.rawFilePath, prepared, platform, checkExists);
    }

    if (matched) {
      const openRoot = openRootByNorm.get(matched.normRoot);
      if (openRoot !== undefined) {
        appendToMap(openWindowFiles, openRoot, file.filePath);
      } else {
        appendToMap(knownWorkspaceFiles, matched.root, file.filePath);
      }
    } else {
      const dir = pMod.dirname(file.filePath);
      orphans.push({
        filePath: file.filePath,
        normFile: normalizePathForMatch(file.filePath, platform),
        dir,
        normDir: normalizePathForMatch(dir, platform),
      });
    }
  }

  if (orphans.length > 0) {
    const uniqueDirs = new Map<string, { dir: string; normDir: string }>();
    for (const orphan of orphans) {
      if (orphan.normDir && !uniqueDirs.has(orphan.normDir)) {
        uniqueDirs.set(orphan.normDir, { dir: orphan.dir, normDir: orphan.normDir });
      }
    }

    const sortedDirs = [...uniqueDirs.values()].sort((a, b) => a.normDir.length - b.normDir.length);
    const topLevelDirs: Array<{ dir: string; normDir: string }> = [];
    for (const cand of sortedDirs) {
      const insideAccepted = topLevelDirs.some((accepted) =>
        isNormalizedWithinWorkspace(cand.normDir, accepted.normDir, sep),
      );
      if (!insideAccepted) {
        topLevelDirs.push(cand);
      }
    }

    for (const orphan of orphans) {
      const group = topLevelDirs.find(
        (root) =>
          orphan.normDir === root.normDir ||
          isNormalizedWithinWorkspace(orphan.normFile, root.normDir, sep),
      );
      appendToMap(orphanDirFiles, group ? group.dir : orphan.dir, orphan.filePath);
    }
  }

  return { openWindowFiles, knownWorkspaceFiles, orphanDirFiles };
}

function resolveMissingWithPrepared(
  file: ClassifiedCliFile,
  openRootByNorm: ReadonlyMap<string, string>,
  prepared: readonly PreparedCandidate[],
  platform: NodeJS.Platform,
  checkExists?: (candidate: PreparedCandidate) => boolean,
): ResolvedMissingCliFile {
  let matched = matchPreparedCandidates(file.filePath, prepared, platform, checkExists);
  if (
    !matched &&
    file.rawFilePath &&
    normalizePathForMatch(file.rawFilePath, platform) !==
      normalizePathForMatch(file.filePath, platform)
  ) {
    matched = matchPreparedCandidates(file.rawFilePath, prepared, platform, checkExists);
  }

  if (matched) {
    const openRoot = openRootByNorm.get(matched.normRoot);
    return {
      filePath: file.filePath,
      workspaceRoot: openRoot ?? matched.root,
      isNewWorkspace: false,
      isOpenWorkspace: openRoot !== undefined,
    };
  }

  const pMod = getPathModule(platform);
  return {
    filePath: file.filePath,
    workspaceRoot: pMod.dirname(file.filePath),
    isNewWorkspace: true,
    isOpenWorkspace: false,
  };
}

/**
 * Resolves the workspace root for a single missing CLI file against open and known workspaces,
 * falling back to its parent directory marked as a new workspace.
 */
export function resolveMissingCliFileWorkspace(
  file: ClassifiedCliFile,
  input: Omit<PlanMissingCliFileInput, "files">,
): ResolvedMissingCliFile {
  const platform = input.platform ?? process.platform;
  const openRootByNorm = new Map<string, string>();
  for (const root of input.openWorkspaceRoots) {
    const normRoot = normalizePathForMatch(root, platform);
    if (normRoot && !openRootByNorm.has(normRoot)) {
      openRootByNorm.set(normRoot, root);
    }
  }
  const prepared = prepareCandidates(
    [...input.openWorkspaceRoots, ...input.knownWorkspaceRoots],
    platform,
  );
  const checkExists = createMemoizedExists(input.exists);
  return resolveMissingWithPrepared(file, openRootByNorm, prepared, platform, checkExists);
}

/**
 * Routes missing CLI file prompts to already-open workspace windows or grouped pending launch
 * windows, deduplicating identical file paths.
 */
export function planMissingCliFileTargets(input: PlanMissingCliFileInput): MissingCliFilePlan {
  const platform = input.platform ?? process.platform;
  const openRootByNorm = new Map<string, string>();
  for (const root of input.openWorkspaceRoots) {
    const normRoot = normalizePathForMatch(root, platform);
    if (normRoot && !openRootByNorm.has(normRoot)) {
      openRootByNorm.set(normRoot, root);
    }
  }

  const prepared = prepareCandidates(
    [...input.openWorkspaceRoots, ...input.knownWorkspaceRoots],
    platform,
  );
  const checkExists = createMemoizedExists(input.exists);

  const openWindowPrompts = new Map<string, MissingCliFileTarget[]>();
  const pendingLaunchPrompts = new Map<string, MissingCliFileTarget[]>();
  const pendingKeyByNormRoot = new Map<string, string>();
  const seenFiles = new Set<string>();

  for (const file of input.files) {
    const normFile = normalizePathForMatch(file.filePath, platform);
    if (!normFile || seenFiles.has(normFile)) continue;
    seenFiles.add(normFile);

    const resolved = resolveMissingWithPrepared(
      file,
      openRootByNorm,
      prepared,
      platform,
      checkExists,
    );
    const target: MissingCliFileTarget = {
      filePath: resolved.filePath,
      workspaceRoot: resolved.workspaceRoot,
      isNewWorkspace: resolved.isNewWorkspace,
    };

    if (resolved.isOpenWorkspace) {
      const list = openWindowPrompts.get(resolved.workspaceRoot);
      if (list) list.push(target);
      else openWindowPrompts.set(resolved.workspaceRoot, [target]);
    } else {
      const normRoot = normalizePathForMatch(resolved.workspaceRoot, platform);
      let groupKey = pendingKeyByNormRoot.get(normRoot);
      if (groupKey === undefined) {
        groupKey = resolved.workspaceRoot;
        pendingKeyByNormRoot.set(normRoot, groupKey);
      }
      const list = pendingLaunchPrompts.get(groupKey);
      if (list) list.push(target);
      else pendingLaunchPrompts.set(groupKey, [target]);
    }
  }

  return { openWindowPrompts, pendingLaunchPrompts };
}
