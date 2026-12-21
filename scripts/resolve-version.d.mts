export interface ResolvedVersionInfo {
  readonly version: string;
  readonly baseVersion: string;
  readonly versionCode: number;
  readonly isDev: boolean;
  readonly tagVersion: string | null;
  readonly commitsAhead: number | null;
  readonly gitSha: string | null;
  readonly dirty: boolean;
}

export interface ResolveVersionInputs {
  readonly baseVersion: string;
  readonly envVersion?: string | null;
  readonly gitDescribe?: string | null;
  readonly gitSha?: string | null;
  readonly gitCommitCount?: number | null;
  readonly gitDirty?: boolean;
}

export interface ResolveVersionOptions {
  readonly repoRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export function computeVersionCode(version: string): number;
export function resolveVersionFromInputs(inputs: ResolveVersionInputs): ResolvedVersionInfo;
export function resolveVersion(options?: ResolveVersionOptions): ResolvedVersionInfo;
