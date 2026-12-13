import * as os from "node:os";

export interface ParsedSshHostEntry {
  readonly name: string;
  readonly hostName: string;
  readonly user: string;
  readonly port: number;
  readonly identityFile?: string;
  readonly proxyJump?: string;
}

export interface ParsedSshTarget {
  readonly host: string;
  readonly port: number;
  readonly username: string;
}

interface MutableBlock {
  readonly patterns: string[];
  hostName?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  proxyJump?: string;
}

export function parseSshTarget(
  rawTarget: string,
  defaultUser = os.userInfo().username || "",
  defaultPort = 22,
): ParsedSshTarget {
  let trimmed = rawTarget.trim();
  if (trimmed.toLowerCase().startsWith("ssh://")) {
    trimmed = trimmed.slice(6).trim().replace(/\/+$/, "");
  }

  let username = defaultUser.trim();
  const atIdx = trimmed.lastIndexOf("@");
  let hostPortPart = trimmed;
  if (atIdx > 0) {
    username = trimmed.slice(0, atIdx).trim();
    hostPortPart = trimmed.slice(atIdx + 1).trim();
  }

  if (hostPortPart.startsWith("[")) {
    const closeBracket = hostPortPart.indexOf("]");
    if (closeBracket > 1) {
      const ipv6 = hostPortPart.slice(1, closeBracket);
      const rest = hostPortPart.slice(closeBracket + 1);
      let port = defaultPort;
      if (rest.startsWith(":")) {
        const parsed = Number.parseInt(rest.slice(1), 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 65535) {
          port = parsed;
        }
      }
      return { host: ipv6, port, username };
    }
  }

  const firstColon = hostPortPart.indexOf(":");
  const lastColon = hostPortPart.lastIndexOf(":");
  if (firstColon > 0 && firstColon === lastColon) {
    const parsedPort = Number.parseInt(hostPortPart.slice(lastColon + 1), 10);
    if (Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
      return {
        host: hostPortPart.slice(0, lastColon).trim(),
        port: parsedPort,
        username,
      };
    }
  }

  return {
    host: hostPortPart,
    port: Math.min(65535, Math.max(1, defaultPort || 22)),
    username,
  };
}

function stripCommentOutsideQuotes(line: string): string {
  let inQuotes = false;
  let out = "";
  for (const ch of line) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      out += ch;
    } else if (ch === "#" && !inQuotes) {
      break;
    } else {
      out += ch;
    }
  }
  return out;
}

function splitDirective(line: string): [string, string] | null {
  let i = 0;
  while (i < line.length && !/\s/.test(line[i] ?? "") && line[i] !== "=") {
    i += 1;
  }
  if (i === 0 || i >= line.length) return null;
  const key = line.slice(0, i);
  let j = i;
  while (j < line.length && /\s/.test(line[j] ?? "")) j += 1;
  if (line[j] === "=") {
    j += 1;
    while (j < line.length && /\s/.test(line[j] ?? "")) j += 1;
  }
  if (j >= line.length) return null;
  return [key, line.slice(j)];
}

function tokenizeValues(raw: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (const ch of raw) {
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (/\s/.test(ch) && !inQuotes) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function hasWildcard(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?");
}

function globMatches(text: string, pattern: string): boolean {
  let re = "^";
  for (const ch of pattern) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  re += "$";
  return new RegExp(re).test(text);
}

function matchesHostPatterns(host: string, patterns: readonly string[]): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      if (globMatches(host, pattern.slice(1))) return false;
    } else if (globMatches(host, pattern)) {
      matched = true;
    }
  }
  return matched;
}

export function parseSshConfig(configText: string): ParsedSshHostEntry[] {
  const blocks: MutableBlock[] = [];
  let currentBlock: MutableBlock | null = null;
  let activeMatchUnsupported = false;

  for (const rawLine of configText.split(/\r?\n/)) {
    const line = stripCommentOutsideQuotes(rawLine).trim();
    if (!line) continue;

    const split = splitDirective(line);
    if (!split) continue;
    const key = split[0].toLowerCase();
    const value = split[1].trim();
    if (!value) continue;

    if (key === "match") {
      currentBlock = null;
      activeMatchUnsupported = true;
      continue;
    }

    if (key === "host") {
      activeMatchUnsupported = false;
      currentBlock = { patterns: tokenizeValues(value) };
      blocks.push(currentBlock);
      continue;
    }

    if (activeMatchUnsupported) continue;

    if (!currentBlock) {
      currentBlock = { patterns: ["*"] };
      blocks.push(currentBlock);
    }

    switch (key) {
      case "hostname":
        if (currentBlock.hostName === undefined) currentBlock.hostName = unquote(value);
        break;
      case "user":
        if (currentBlock.user === undefined) currentBlock.user = unquote(value);
        break;
      case "port": {
        const p = Number.parseInt(unquote(value), 10);
        if (Number.isFinite(p) && p >= 1 && p <= 65535 && currentBlock.port === undefined) {
          currentBlock.port = p;
        }
        break;
      }
      case "identityfile":
        if (currentBlock.identityFile === undefined) currentBlock.identityFile = unquote(value);
        break;
      case "proxyjump": {
        if (currentBlock.proxyJump === undefined) {
          const cleaned = unquote(value);
          currentBlock.proxyJump = cleaned.toLowerCase() === "none" ? "" : cleaned;
        }
        break;
      }
      default:
        break;
    }
  }

  const concreteAliases: string[] = [];
  const seenAliases = new Set<string>();
  for (const block of blocks) {
    for (const pattern of block.patterns) {
      if (!hasWildcard(pattern) && !pattern.startsWith("!") && !seenAliases.has(pattern)) {
        seenAliases.add(pattern);
        concreteAliases.push(pattern);
      }
    }
  }

  return concreteAliases.map((alias) => {
    let hostName: string | undefined;
    let user: string | undefined;
    let port: number | undefined;
    let identityFile: string | undefined;
    let proxyJump: string | undefined;

    const ordered = [...blocks].sort((a, b) => {
      const aSpec = a.patterns.some((p) => !hasWildcard(p) && !p.startsWith("!")) ? 0 : 1;
      const bSpec = b.patterns.some((p) => !hasWildcard(p) && !p.startsWith("!")) ? 0 : 1;
      return aSpec - bSpec;
    });

    for (const block of ordered) {
      if (!matchesHostPatterns(alias, block.patterns)) continue;
      if (hostName === undefined && block.hostName !== undefined) {
        hostName = block.hostName.replace(/%h/g, alias);
      }
      if (user === undefined && block.user !== undefined) user = block.user;
      if (port === undefined && block.port !== undefined) port = block.port;
      if (identityFile === undefined && block.identityFile !== undefined) {
        identityFile = block.identityFile;
      }
      if (proxyJump === undefined && block.proxyJump !== undefined) {
        proxyJump = block.proxyJump;
      }
    }

    return {
      name: alias,
      hostName: (hostName ?? alias).trim(),
      user: (user ?? "").trim(),
      port: Math.min(65535, Math.max(1, port ?? 22)),
      identityFile: identityFile?.trim() || undefined,
      proxyJump: proxyJump?.trim() || undefined,
    };
  });
}
