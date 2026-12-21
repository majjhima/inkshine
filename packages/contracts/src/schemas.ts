import * as v from "valibot";

export const EditorModeSchema = v.picklist(["wysiwyg", "raw", "reading"]);
export type EditorMode = v.InferOutput<typeof EditorModeSchema>;

export const ThemePreferenceSchema = v.picklist(["omarchy", "system", "dark", "light"]);
export type ThemePreference = v.InferOutput<typeof ThemePreferenceSchema>;

export const LineEndingPreferenceSchema = v.picklist(["lf", "crlf"]);
export type LineEndingPreference = v.InferOutput<typeof LineEndingPreferenceSchema>;

export const HostConnectionModeSchema = v.picklist([
  "local",
  "local-saf",
  "termux",
  "ssh",
  "remote",
]);
export type HostConnectionMode = v.InferOutput<typeof HostConnectionModeSchema>;

export const SshRemotePlatformSchema = v.picklist(["auto", "posix", "windows"]);
export type SshRemotePlatform = v.InferOutput<typeof SshRemotePlatformSchema>;

export const SshKeyOriginSchema = v.picklist(["generated", "imported"]);
export type SshKeyOrigin = v.InferOutput<typeof SshKeyOriginSchema>;

export const SshKeyInfoSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  name: v.pipe(v.string(), v.minLength(1)),
  keyType: v.string(),
  encrypted: v.boolean(),
  fingerprint: v.optional(v.string()),
  createdAt: v.number(),
  unlocked: v.optional(v.boolean()),
  unlockedUntil: v.optional(v.number()),
  biometricEnabled: v.optional(v.boolean()),
  publicKey: v.optional(v.string()),
  authorizedKeysEntry: v.optional(v.string()),
  origin: v.optional(SshKeyOriginSchema),
});
export type SshKeyInfo = v.InferOutput<typeof SshKeyInfoSchema>;

export const SshAgentStatusSchema = v.object({
  unlockedKeyIds: v.array(v.string()),
  ttlMinutes: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1440)),
  lockOnScreenOff: v.boolean(),
  biometricAvailable: v.optional(v.boolean()),
});
export type SshAgentStatus = v.InferOutput<typeof SshAgentStatusSchema>;

export const SshHostProfileSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  name: v.pipe(v.string(), v.minLength(1)),
  host: v.pipe(v.string(), v.minLength(1)),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  username: v.string(),
  keyId: v.optional(v.string()),
  identityFileHint: v.optional(v.string()),
  proxyJump: v.optional(v.string()),
  workspace: v.optional(v.string()),
  lastWorkspace: v.optional(v.string()),
  remotePlatform: v.optional(SshRemotePlatformSchema, "auto"),
  lastConnectedAt: v.optional(v.number()),
});
export type SshHostProfile = v.InferOutput<typeof SshHostProfileSchema>;

export const SshHostKeyChallengeSchema = v.object({
  host: v.string(),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  keyType: v.string(),
  fingerprint: v.string(),
  mismatch: v.boolean(),
  expectedFingerprint: v.optional(v.string()),
});
export type SshHostKeyChallenge = v.InferOutput<typeof SshHostKeyChallengeSchema>;

export const SshConnectRequestSchema = v.object({
  profileId: v.optional(v.string()),
  name: v.optional(v.string()),
  host: v.pipe(v.string(), v.minLength(1)),
  port: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535))),
  username: v.optional(v.string()),
  keyId: v.optional(v.string()),
  proxyJump: v.optional(v.string()),
  passphrase: v.optional(v.string()),
  password: v.optional(v.string()),
  workspace: v.optional(v.string()),
  remotePlatform: v.optional(SshRemotePlatformSchema),
  trustFingerprint: v.optional(v.string()),
  saveProfile: v.optional(v.boolean()),
});
export type SshConnectRequest = v.InferOutput<typeof SshConnectRequestSchema>;

export const SshAuthRequiredSchema = v.picklist(["none", "biometric", "passphrase", "password"]);
export type SshAuthRequired = v.InferOutput<typeof SshAuthRequiredSchema>;

export const SshDisconnectReasonSchema = v.picklist(["intentional", "connection-lost"]);
export type SshDisconnectReason = v.InferOutput<typeof SshDisconnectReasonSchema>;

export const HostConnectionStatusSchema = v.picklist([
  "disconnected",
  "connecting",
  "connected",
  "error",
]);
export type HostConnectionStatus = v.InferOutput<typeof HostConnectionStatusSchema>;

export const HostConnectionStateSchema = v.object({
  mode: HostConnectionModeSchema,
  status: HostConnectionStatusSchema,
  serverUrl: v.optional(v.string()),
  detail: v.optional(v.string()),
  sshTarget: v.optional(v.string()),
  sshProfileId: v.optional(v.string()),
  sshReconnectAvailable: v.optional(v.boolean()),
  sshDisconnectReason: v.optional(SshDisconnectReasonSchema),
  sshKeyId: v.optional(v.string()),
  sshKeyName: v.optional(v.string()),
  sshAuthRequired: v.optional(SshAuthRequiredSchema),
  sshPassphraseFallback: v.optional(v.boolean()),
  sshReconnectTrigger: v.optional(v.number()),
  termuxInstalled: v.optional(v.boolean()),
  termuxPermissionGranted: v.optional(v.boolean()),
});
export type HostConnectionState = v.InferOutput<typeof HostConnectionStateSchema>;

export const SshReconnectRequestSchema = v.object({
  passphrase: v.optional(v.string()),
  password: v.optional(v.string()),
  trustFingerprint: v.optional(v.string()),
});
export type SshReconnectRequest = v.InferOutput<typeof SshReconnectRequestSchema>;

export const SshConnectResultSchema = v.object({
  state: HostConnectionStateSchema,
  connected: v.boolean(),
  hostKeyChallenge: v.optional(SshHostKeyChallengeSchema),
  passphraseRequired: v.optional(v.boolean()),
  remoteHostDisabled: v.optional(v.boolean()),
  errorMessage: v.optional(v.string()),
  profileId: v.optional(v.string()),
});
export type SshConnectResult = v.InferOutput<typeof SshConnectResultSchema>;

export const DirectoryEntrySchema = v.object({
  name: v.string(),
  path: v.string(),
});
export type DirectoryEntry = v.InferOutput<typeof DirectoryEntrySchema>;

export const EditorSettingsSchema = v.object({
  schemaVersion: v.literal(1),
  defaultMode: EditorModeSchema,
  vimEnabled: v.boolean(),
  autosave: v.boolean(),
  autosaveDelayMs: v.pipe(v.number(), v.integer(), v.minValue(250), v.maxValue(30_000)),
  theme: ThemePreferenceSchema,
  fontSizePx: v.pipe(v.number(), v.integer(), v.minValue(11), v.maxValue(28)),
  sidebarVisible: v.boolean(),
  sidebarWidthPx: v.pipe(v.number(), v.integer(), v.minValue(160), v.maxValue(520)),
  wordWrap: v.optional(v.boolean(), true),
  backlinksEnabled: v.optional(v.boolean(), false),
  remoteHostEnabled: v.optional(v.boolean(), false),
  remoteAllowedRoots: v.optional(v.array(v.string()), []),
  remoteAllowAnyFolder: v.optional(v.boolean(), false),
  fileLineEndings: v.optional(v.record(v.string(), LineEndingPreferenceSchema), {}),
});
export type EditorSettings = v.InferOutput<typeof EditorSettingsSchema>;

export const DEFAULT_SETTINGS: EditorSettings = {
  schemaVersion: 1,
  defaultMode: "wysiwyg",
  vimEnabled: false,
  autosave: true,
  autosaveDelayMs: 1200,
  theme: "omarchy",
  fontSizePx: 15,
  sidebarVisible: true,
  sidebarWidthPx: 250,
  wordWrap: true,
  backlinksEnabled: false,
  remoteHostEnabled: false,
  remoteAllowedRoots: [],
  remoteAllowAnyFolder: false,
  fileLineEndings: {},
};

export const ThemePaletteSchema = v.object({
  name: v.string(),
  mode: v.picklist(["dark", "light"]),
  background: v.string(),
  surface: v.string(),
  surfaceElevated: v.string(),
  border: v.string(),
  foreground: v.string(),
  mutedForeground: v.string(),
  accent: v.string(),
  selection: v.string(),
  red: v.string(),
  yellow: v.string(),
  green: v.string(),
  cyan: v.string(),
  blue: v.string(),
  magenta: v.string(),
  orange: v.string(),
});
export type ThemePalette = v.InferOutput<typeof ThemePaletteSchema>;

export const HotExitTabSchema = v.object({
  filePath: v.string(),
  dirtyContent: v.nullable(v.string()),
  baseHash: v.nullable(v.string()),
  mode: EditorModeSchema,
  cursorOffset: v.pipe(v.number(), v.integer(), v.minValue(0)),
  lineEnding: v.optional(LineEndingPreferenceSchema),
});
export type HotExitTab = v.InferOutput<typeof HotExitTabSchema>;

export const HotExitWindowSchema = v.object({
  windowKey: v.string(),
  workspaceRoot: v.nullable(v.string()),
  activeFilePath: v.nullable(v.string()),
  tabs: v.array(HotExitTabSchema),
  // Set when the user closes this window while others stay open; a bare launch skips it.
  closed: v.optional(v.boolean()),
});
export type HotExitWindow = v.InferOutput<typeof HotExitWindowSchema>;

export const HotExitStateSchema = v.object({
  schemaVersion: v.literal(1),
  windows: v.array(HotExitWindowSchema),
});
export type HotExitState = v.InferOutput<typeof HotExitStateSchema>;

export const ReviewCommentSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  schemaVersion: v.literal(1),
  projectRoot: v.pipe(v.string(), v.minLength(1)),
  filePath: v.pipe(v.string(), v.minLength(1)),
  context: v.picklist(["diff", "file"]),
  side: v.optional(v.picklist(["old", "new"])),
  startLine: v.pipe(v.number(), v.integer(), v.minValue(1)),
  endLine: v.pipe(v.number(), v.integer(), v.minValue(1)),
  excerpt: v.string(),
  excerptHash: v.pipe(v.string(), v.minLength(8)),
  body: v.pipe(v.string(), v.minLength(1)),
  status: v.picklist(["open", "resolved"]),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type ReviewComment = v.InferOutput<typeof ReviewCommentSchema>;

export const ReviewFileSchema = v.object({
  schemaVersion: v.literal(1),
  comments: v.array(ReviewCommentSchema),
});
export type ReviewFile = v.InferOutput<typeof ReviewFileSchema>;

export const FileTreeNodeSchema: v.GenericSchema<FileTreeNode> = v.object({
  name: v.string(),
  path: v.string(),
  relativePath: v.string(),
  kind: v.picklist(["file", "directory"]),
  children: v.optional(v.array(v.lazy(() => FileTreeNodeSchema))),
});

export interface FileTreeNode {
  readonly name: string;
  readonly path: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory";
  readonly children?: readonly FileTreeNode[];
}

export const SearchMatchSchema = v.object({
  filePath: v.string(),
  relativePath: v.string(),
  line: v.pipe(v.number(), v.integer(), v.minValue(1)),
  column: v.pipe(v.number(), v.integer(), v.minValue(1)),
  preview: v.string(),
});
export type SearchMatch = v.InferOutput<typeof SearchMatchSchema>;

export const KnownWorkspaceSchema = v.object({
  path: v.pipe(v.string(), v.minLength(1)),
  lastOpenedAt: v.number(),
});
export type KnownWorkspace = v.InferOutput<typeof KnownWorkspaceSchema>;

export const KnownWorkspacesFileSchema = v.object({
  schemaVersion: v.literal(1),
  workspaces: v.array(KnownWorkspaceSchema),
});

export function sortKnownWorkspaces<T extends KnownWorkspace>(
  list: readonly T[],
  by: "recent" | "name",
): T[] {
  const name = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  return [...list].sort((a, b) =>
    by === "recent"
      ? b.lastOpenedAt - a.lastOpenedAt
      : name(a.path).localeCompare(name(b.path)) || a.path.localeCompare(b.path),
  );
}
