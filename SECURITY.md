# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately using [GitHub Security Advisories](https://github.com/majjhima/inkshine/security/advisories/new) instead of opening a public issue.

Please include:
- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof-of-concept file.
- Your Inkshine version, OS/platform, and whether any external CLI tools (`rg`, `git`, Termux, OpenSSH) were involved.

## Security Architecture Notes

- **Renderer isolation:** Electron windows run with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a strict production Content Security Policy (`script-src 'self'`), and a `will-navigate` guard blocking non-app navigations (routing approved `http`/`https`/`mailto` links via the OS handler). Android restricts in-WebView navigation strictly to the app entry origin/path, accepts incoming intents only over `content://` URIs (`file://` rejected), and serves `/inkshine-asset` responses with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `text/plain` downgrades for HTML/XHTML/JS MIME types.
- **Filesystem & Git confinement:** Workspace reads, writes, renames, trash operations, central session persistence, and `inkshine-asset://` media requests canonicalize paths via `realpath` and enforce workspace/document confinement (`confinePath` with root mutation guards) to prevent `..` traversal and symlink escapes. Git diff subprocesses disable repository hooks and external filters (`-c core.fsmonitor=false -c core.hooksPath=/dev/null`, `--no-ext-diff --no-textconv`) and confine paths before inspection.
- **Remote host & Android isolation:** Remote SSH host access (`inkshine-host`) is disabled by default (`--require-opt-in`) and confined to host-configured `remoteAllowedRoots`; per-session 256-bit Bearer tokens are passed over `stdin`; SSH clients enforce `@revoked` and TOFU `known_hosts` verification (rejecting host key-type mismatches); Android encrypts both stored SSH private keys (regex and canonical-path confined) and saved remote Bearer tokens (`remoteTokenEnc`) using Android Keystore AES-GCM; and both `network_security_config.xml` and in-app remote URL validation block cleartext HTTP everywhere except loopback (`127.0.0.1` / `localhost` / `[::1]`). See [docs/remote-hosts.md](docs/remote-hosts.md).
- **Safe rendering:** Local SVG previews render in `<img>` elements (no script execution), Mermaid renders with `securityLevel: "strict"`, and KaTeX renders with `trust: false`.
