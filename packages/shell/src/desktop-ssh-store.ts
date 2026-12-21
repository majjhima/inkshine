import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SshHostProfile, SshKeyInfo } from "@inkshine/contracts";
import type { AppDirectories } from "@inkshine/workspace-fs";
import { utils as sshUtils } from "ssh2";
import { parseSshConfig } from "./ssh-config-parser.ts";

interface StoredKeyRecord extends SshKeyInfo {
  readonly filePath: string;
}

export type KnownHostVerifyResult =
  | {
      readonly status: "trusted";
      readonly keyType: string;
      readonly fingerprint: string;
    }
  | {
      readonly status: "untrusted";
      readonly keyType: string;
      readonly fingerprint: string;
    }
  | {
      readonly status: "mismatch";
      readonly keyType: string;
      readonly fingerprint: string;
      readonly expectedFingerprint: string;
    };

export function canonicalKnownHostName(host: string, port: number): string {
  const clean = host.trim();
  return port === 22 ? clean : `[${clean}]:${port}`;
}

export function sha256Fingerprint(publicKeyBlob: Buffer): string {
  const digest = crypto
    .createHash("sha256")
    .update(publicKeyBlob)
    .digest("base64")
    .replace(/=+$/, "");
  return `SHA256:${digest}`;
}

export function parseWireKeyType(blob: Buffer): string {
  if (blob.length < 4) return "ssh";
  const len = blob.readUInt32BE(0);
  if (len <= 0 || 4 + len > blob.length) return "ssh";
  return blob.subarray(4, 4 + len).toString("utf8");
}

function normalizeKeyTypeName(rawType: string): string {
  const lower = rawType.toLowerCase();
  if (lower.includes("ed25519")) return "ed25519";
  if (lower.includes("ed448")) return "ed448";
  if (lower.includes("ecdsa")) return "ecdsa";
  if (lower.includes("rsa")) return "rsa";
  if (lower.includes("dss") || lower.includes("dsa")) return "dsa";
  return lower || "ssh";
}

function writeAtomicSync(targetPath: string, data: string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`,
  );
  fs.writeFileSync(tmpPath, data, { encoding: "utf8", mode });
  fs.chmodSync(tmpPath, mode);
  fs.renameSync(tmpPath, targetPath);
}

function hostTokenMatches(token: string, candidates: readonly string[]): boolean {
  if (token.startsWith("|1|")) {
    const parts = token.split("|");
    // OpenSSH hashed host syntax: |1|<base64_salt>|<base64_hmac_sha1>
    if (parts.length !== 4 || !parts[2] || !parts[3]) return false;
    try {
      const salt = Buffer.from(parts[2], "base64");
      const expected = Buffer.from(parts[3], "base64");
      for (const candidate of candidates) {
        const hmac = crypto.createHmac("sha1", salt).update(candidate, "utf8").digest();
        if (hmac.length === expected.length && crypto.timingSafeEqual(hmac, expected)) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }
  return candidates.includes(token);
}

function checkKnownHostsLines(
  lines: readonly string[],
  candidates: readonly string[],
  presentedKeyBase64: string,
  presentedKeyType: string,
): { matched: boolean; mismatchedExpectedFp?: string; revoked?: boolean } {
  let sameTypeMismatchedFp: string | undefined;
  let anyTypeMismatchedFp: string | undefined;
  let sawMatch = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let body = trimmed;
    let isRevoked = false;
    let isCertAuthority = false;
    if (body.startsWith("@")) {
      const sp = body.search(/\s/);
      if (sp < 0) continue;
      const marker = body.slice(0, sp);
      if (marker === "@revoked") isRevoked = true;
      else if (marker === "@cert-authority") isCertAuthority = true;
      body = body.slice(sp).trim();
    }
    if (isCertAuthority) continue;

    const parts = body.split(/\s+/);
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) continue;
    const hostTokens = parts[0].split(",");
    const matched = hostTokens.some((tok) => hostTokenMatches(tok, candidates));
    if (!matched) continue;

    if (isRevoked) {
      if (parts[2] === presentedKeyBase64 && parts[1] === presentedKeyType) {
        return { matched: false, mismatchedExpectedFp: "REVOKED", revoked: true };
      }
      continue;
    }

    if (parts[2] === presentedKeyBase64 && parts[1] === presentedKeyType) {
      sawMatch = true;
      continue;
    }
    try {
      const fp = sha256Fingerprint(Buffer.from(parts[2], "base64"));
      if (parts[1] === presentedKeyType && !sameTypeMismatchedFp) {
        sameTypeMismatchedFp = fp;
      } else if (!anyTypeMismatchedFp) {
        anyTypeMismatchedFp = fp;
      }
    } catch {
      // Ignore malformed base64 entries
    }
  }

  if (sawMatch) {
    return { matched: true };
  }

  return {
    matched: false,
    mismatchedExpectedFp: sameTypeMismatchedFp ?? anyTypeMismatchedFp,
  };
}

export function resolveSshConnectWorkspace(
  explicitWorkspace: string | undefined,
  profile: SshHostProfile | null | undefined,
): string | undefined {
  return (
    explicitWorkspace?.trim() ||
    profile?.lastWorkspace?.trim() ||
    profile?.workspace?.trim() ||
    undefined
  );
}

export class DesktopSshStore {
  readonly sshDir: string;
  readonly knownHostsFile: string;
  private readonly keysMetaFile: string;
  private readonly profilesFile: string;
  private readonly userKnownHostsFile: string | null;

  constructor(
    dirs: AppDirectories,
    env: NodeJS.ProcessEnv = process.env,
    homeDir: string = os.homedir(),
  ) {
    this.sshDir = path.join(dirs.data, "ssh");
    this.knownHostsFile = path.join(this.sshDir, "known_hosts");
    this.keysMetaFile = path.join(this.sshDir, "keys.json");
    this.profilesFile = path.join(this.sshDir, "profiles.json");
    const isTestIsolated = Boolean(env.INKSHINE_CONFIG_DIR || env.INKSHINE_DATA_DIR);
    this.userKnownHostsFile = isTestIsolated ? null : path.join(homeDir, ".ssh", "known_hosts");
    fs.mkdirSync(this.sshDir, { recursive: true });
  }

  private toPublicKeyInfo(rec: StoredKeyRecord): SshKeyInfo {
    return {
      id: rec.id,
      name: rec.name,
      keyType: rec.keyType,
      encrypted: rec.encrypted,
      ...(rec.fingerprint ? { fingerprint: rec.fingerprint } : {}),
      createdAt: rec.createdAt,
      origin: "imported",
    };
  }

  private loadKeyRecords(): StoredKeyRecord[] {
    if (!fs.existsSync(this.keysMetaFile)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.keysMetaFile, "utf8")) as StoredKeyRecord[];
      return Array.isArray(parsed) ? parsed.filter((k) => Boolean(k?.id && k?.filePath)) : [];
    } catch {
      return [];
    }
  }

  private saveKeyRecords(records: readonly StoredKeyRecord[]): void {
    writeAtomicSync(this.keysMetaFile, `${JSON.stringify(records, null, 2)}\n`);
  }

  listKeys(): SshKeyInfo[] {
    return this.loadKeyRecords().map((k) => this.toPublicKeyInfo(k));
  }

  findKey(keyId: string): SshKeyInfo | null {
    const found = this.loadKeyRecords().find((k) => k.id === keyId);
    return found ? this.toPublicKeyInfo(found) : null;
  }

  readPrivateKeyBytes(keyId: string): Buffer | null {
    const found = this.loadKeyRecords().find((k) => k.id === keyId);
    if (!found || !fs.existsSync(found.filePath)) return null;
    return fs.readFileSync(found.filePath);
  }

  importKeyFromPath(rawFilePath: string): SshKeyInfo {
    const absPath = path.resolve(rawFilePath);
    const bytes = fs.readFileSync(absPath);
    const name = path.basename(absPath) || "id_ssh";
    let parsed: ReturnType<typeof sshUtils.parseKey>;
    try {
      parsed = sshUtils.parseKey(bytes);
    } catch (err) {
      throw new Error(
        `Invalid SSH private key: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let encrypted = false;
    let keyType = "ssh";
    let fingerprint: string | undefined;

    if (parsed instanceof Error) {
      const msg = parsed.message.toLowerCase();
      if (msg.includes("encrypted") || msg.includes("passphrase") || msg.includes("cipher")) {
        encrypted = true;
        const textHead = bytes.subarray(0, 512).toString("utf8");
        if (textHead.includes("RSA")) keyType = "rsa";
        else if (textHead.includes("EC")) keyType = "ecdsa";
      } else {
        throw new Error(`Unsupported SSH key (${name}): ${parsed.message}`);
      }
    } else {
      const keyObj = Array.isArray(parsed) ? parsed[0] : parsed;
      if (!keyObj) throw new Error(`No private key found in ${name}`);
      keyType = normalizeKeyTypeName(keyObj.type ?? "ssh");
      const pubBlob = keyObj.getPublicSSH?.();
      if (Buffer.isBuffer(pubBlob) && pubBlob.length > 0) {
        fingerprint = sha256Fingerprint(pubBlob);
      }
    }

    const existing = this.loadKeyRecords();
    const samePath = existing.find((k) => path.resolve(k.filePath) === absPath);
    const record: StoredKeyRecord = {
      id: samePath?.id ?? crypto.randomUUID(),
      name,
      keyType,
      encrypted,
      ...(fingerprint ? { fingerprint } : {}),
      createdAt: samePath?.createdAt ?? Date.now(),
      filePath: absPath,
    };
    const next = [record, ...existing.filter((k) => k.id !== record.id)];
    this.saveKeyRecords(next);
    return this.toPublicKeyInfo(record);
  }

  deleteKey(keyId: string): void {
    const next = this.loadKeyRecords().filter((k) => k.id !== keyId);
    this.saveKeyRecords(next);
    const updatedProfiles = this.listProfiles().map((p) =>
      p.keyId === keyId ? { ...p, keyId: undefined } : p,
    );
    this.saveProfiles(updatedProfiles);
  }

  listProfiles(): SshHostProfile[] {
    if (!fs.existsSync(this.profilesFile)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.profilesFile, "utf8")) as SshHostProfile[];
      return Array.isArray(parsed) ? parsed.filter((p) => Boolean(p?.id && p?.host)) : [];
    } catch {
      return [];
    }
  }

  private saveProfiles(profiles: readonly SshHostProfile[]): void {
    writeAtomicSync(this.profilesFile, `${JSON.stringify(profiles, null, 2)}\n`);
  }

  findProfile(profileId: string): SshHostProfile | null {
    return this.listProfiles().find((p) => p.id === profileId) ?? null;
  }

  saveProfile(input: Omit<SshHostProfile, "id"> & { readonly id?: string }): SshHostProfile {
    const current = this.listProfiles();
    const id = input.id?.trim() || crypto.randomUUID();
    const existing = current.find((p) => p.id === id);
    const resolvedLastWorkspace = input.lastWorkspace?.trim() || existing?.lastWorkspace?.trim();
    const clean: SshHostProfile = {
      id,
      name: input.name.trim() || input.host.trim(),
      host: input.host.trim(),
      port: Math.min(65535, Math.max(1, Math.trunc(input.port || 22))),
      username: input.username.trim(),
      ...(input.keyId?.trim() ? { keyId: input.keyId.trim() } : {}),
      ...(input.identityFileHint?.trim()
        ? { identityFileHint: input.identityFileHint.trim() }
        : {}),
      ...(input.proxyJump?.trim() ? { proxyJump: input.proxyJump.trim() } : {}),
      ...(input.workspace?.trim() ? { workspace: input.workspace.trim() } : {}),
      ...(resolvedLastWorkspace ? { lastWorkspace: resolvedLastWorkspace } : {}),
      remotePlatform: input.remotePlatform ?? "auto",
      ...(input.lastConnectedAt ? { lastConnectedAt: input.lastConnectedAt } : {}),
    };
    this.saveProfiles([clean, ...current.filter((p) => p.id !== id)]);
    return clean;
  }

  updateProfileLastWorkspace(profileId: string, workspaceRoot: string): SshHostProfile | null {
    const cleanId = profileId.trim();
    if (!cleanId) return null;
    const cleanWorkspace = workspaceRoot.trim();
    const current = this.listProfiles();
    const idx = current.findIndex((p) => p.id === cleanId);
    if (idx < 0) return null;
    const existing = current[idx];
    if (!existing) return null;
    if ((existing.lastWorkspace ?? "") === cleanWorkspace) return existing;
    const { lastWorkspace: _prev, ...rest } = existing;
    const updated: SshHostProfile = cleanWorkspace
      ? { ...rest, lastWorkspace: cleanWorkspace }
      : rest;
    const next = [...current];
    next[idx] = updated;
    this.saveProfiles(next);
    return updated;
  }

  deleteProfile(profileId: string): void {
    this.saveProfiles(this.listProfiles().filter((p) => p.id !== profileId));
  }

  importSshConfigFile(configFilePath: string, homeDir: string = os.homedir()): SshHostProfile[] {
    const raw = fs.readFileSync(path.resolve(configFilePath), "utf8");
    const entries = parseSshConfig(raw);
    const profiles = [...this.listProfiles()];
    const existingKeys = this.loadKeyRecords();

    for (const entry of entries) {
      let matchedKeyId: string | undefined;
      if (entry.identityFile) {
        const expanded = entry.identityFile.startsWith("~/")
          ? path.join(homeDir, entry.identityFile.slice(2))
          : entry.identityFile;
        const base = path.basename(expanded);
        const byBase = existingKeys.find(
          (k) => path.resolve(k.filePath) === path.resolve(expanded) || k.name === base,
        );
        if (byBase) {
          matchedKeyId = byBase.id;
        } else if (fs.existsSync(expanded)) {
          try {
            matchedKeyId = this.importKeyFromPath(expanded).id;
          } catch {
            // Leave optional key unlinked if unreadable or public-only.
          }
        }
      }

      const idx = profiles.findIndex(
        (p) =>
          p.name.toLowerCase() === entry.name.toLowerCase() ||
          (p.host === entry.hostName && p.port === entry.port && p.username === entry.user),
      );
      const existingProfile = idx >= 0 ? profiles[idx] : undefined;
      if (existingProfile) {
        profiles[idx] = {
          ...existingProfile,
          name: entry.name,
          host: entry.hostName,
          port: entry.port,
          username: entry.user || existingProfile.username,
          keyId: existingProfile.keyId ?? matchedKeyId,
          identityFileHint: entry.identityFile ?? existingProfile.identityFileHint,
          proxyJump: entry.proxyJump ?? existingProfile.proxyJump,
        };
      } else {
        profiles.unshift({
          id: crypto.randomUUID(),
          name: entry.name,
          host: entry.hostName,
          port: entry.port,
          username: entry.user,
          ...(matchedKeyId ? { keyId: matchedKeyId } : {}),
          ...(entry.identityFile ? { identityFileHint: entry.identityFile } : {}),
          ...(entry.proxyJump ? { proxyJump: entry.proxyJump } : {}),
          remotePlatform: "auto",
        });
      }
    }

    this.saveProfiles(profiles);
    return profiles;
  }

  verifyHostKey(host: string, port: number, rawKeyBlob: Buffer): KnownHostVerifyResult {
    const keyType = parseWireKeyType(rawKeyBlob);
    const fingerprint = sha256Fingerprint(rawKeyBlob);
    const b64 = rawKeyBlob.toString("base64");
    const cleanHost = host.trim();
    const canonical = canonicalKnownHostName(cleanHost, port);
    const candidates = port === 22 ? [cleanHost, `[${cleanHost}]:22`] : [canonical];

    const filesToCheck = [
      this.knownHostsFile,
      ...(this.userKnownHostsFile ? [this.userKnownHostsFile] : []),
    ];

    let matchedAny = false;
    let mismatchExpected: string | undefined;
    for (const khPath of filesToCheck) {
      if (!fs.existsSync(khPath)) continue;
      const lines = fs.readFileSync(khPath, "utf8").split(/\r?\n/);
      const res = checkKnownHostsLines(lines, candidates, b64, keyType);
      if (res.revoked) {
        return {
          status: "mismatch",
          keyType,
          fingerprint,
          expectedFingerprint: "REVOKED",
        };
      }
      if (res.matched) {
        matchedAny = true;
      } else if (!mismatchExpected && res.mismatchedExpectedFp) {
        mismatchExpected = res.mismatchedExpectedFp;
      }
    }

    if (matchedAny) {
      return { status: "trusted", keyType, fingerprint };
    }

    if (mismatchExpected) {
      return {
        status: "mismatch",
        keyType,
        fingerprint,
        expectedFingerprint: mismatchExpected,
      };
    }

    return { status: "untrusted", keyType, fingerprint };
  }

  trustHostKey(host: string, port: number, keyType: string, rawKeyBlob: Buffer): void {
    const canonical = canonicalKnownHostName(host, port);
    const line = `${canonical} ${keyType} ${rawKeyBlob.toString("base64")}\n`;
    const existing = fs.existsSync(this.knownHostsFile)
      ? fs.readFileSync(this.knownHostsFile, "utf8")
      : "";
    const prefix = existing && !existing.endsWith("\n") ? `${existing}\n` : existing;
    writeAtomicSync(this.knownHostsFile, `${prefix}${line}`, 0o600);
  }

  forgetKnownHost(host: string, port: number): boolean {
    if (!fs.existsSync(this.knownHostsFile)) return false;
    const cleanHost = host.trim();
    const canonical = canonicalKnownHostName(cleanHost, port);
    const candidates = port === 22 ? [cleanHost, `[${cleanHost}]:22`] : [canonical];
    const lines = fs.readFileSync(this.knownHostsFile, "utf8").split(/\r?\n/);
    let changed = false;
    const retained: string[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        if (line.length > 0) retained.push(line);
        continue;
      }
      const spIdx = trimmed.search(/\s/);
      if (spIdx <= 0) {
        retained.push(line);
        continue;
      }
      const hostField = trimmed.slice(0, spIdx);
      const rest = trimmed.slice(spIdx);
      const tokens = hostField.split(",");
      const remainingTokens = tokens.filter((tok) => !hostTokenMatches(tok, candidates));
      if (remainingTokens.length !== tokens.length) {
        changed = true;
        if (remainingTokens.length > 0) {
          retained.push(`${remainingTokens.join(",")}${rest}`);
        }
      } else {
        retained.push(line);
      }
    }

    if (changed) {
      writeAtomicSync(
        this.knownHostsFile,
        retained.length > 0 ? `${retained.join("\n")}\n` : "",
        0o600,
      );
    }
    return changed;
  }
}
