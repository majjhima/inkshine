# Contributing to Inkshine

Contributions are welcome! Before writing code, please read [AGENTS.md](AGENTS.md), [docs/architecture.md](docs/architecture.md), and [docs/development.md](docs/development.md) so your changes preserve Inkshine's core invariants.

## Core Invariants

1. **Zero-byte mutation:** Opening a file, scrolling, or switching modes must never alter a single byte of the document, and CRLF line endings must be preserved on save.
2. **Browser-pure core packages:** `packages/contracts/src`, `packages/editor-core/src`, and `packages/ui/src` must contain zero Node.js or Electron imports (`tests/boundaries.test.ts` enforces this).
3. **Zero repo pollution:** Never write editor state or config files into a user's workspace directory; keep app state in XDG user directories.
4. **Isolated tests:** Tests must isolate `INKSHINE_CONFIG_DIR`, `INKSHINE_DATA_DIR`, `INKSHINE_CACHE_DIR`, and `INKSHINE_SOCKET_PATH` rather than touching live user config.

## Quick Verification

```bash
pnpm install
pnpm check       # Biome lint + TypeScript/svelte-check + Vitest + UI, shell & host-server builds
pnpm test:e2e    # Real Electron E2E test suite (runs headless in rootless Podman on Linux; use pnpm test:e2e:host or INKSHINE_E2E_HOST=1 for host display)
```

For Android builds, desktop packaging, and emulator E2E suites, see [docs/development.md](docs/development.md).

## Submitting Pull Requests

- Keep changes focused and add unit tests or E2E coverage in `tests/e2e-electron.mjs` when modifying user-facing behavior.
- Run `pnpm format` and `pnpm check` before pushing.
- Describe the problem, approach, and verification steps in the PR template.
