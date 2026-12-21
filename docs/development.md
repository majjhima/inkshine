# Development, Building & Packaging

This guide covers local workspace setup, running tests, building desktop and Android artifacts, and signing releases. Before contributing code, read [CONTRIBUTING.md](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md).

---

## Prerequisites

- **[Node.js](https://nodejs.org/)** (v22+) and **[pnpm](https://pnpm.io/)** (pinned via `packageManager` in `package.json`).
- **Desktop runs:** System **[Electron](https://www.electronjs.org/)** (`omarchy pkg add electron` on Omarchy, `sudo pacman -S electron` on Arch, or set `INKSHINE_ELECTRON_BIN`).
- **Optional (recommended on Linux):** Rootless **Podman** — runs desktop Electron E2E tests headlessly without disturbing your compositor, builds Android APKs with zero host Java/SDK setup, and runs the headless Android 15 emulator E2E suite when `/dev/kvm` is present.

---

## Workspace Commands

```bash
pnpm install             # Install all JS workspace dependencies
pnpm check               # Biome lint + TypeScript/svelte-check + Vitest + UI, shell & host-server builds
pnpm lint                # Biome check across the repository
pnpm format              # Biome format --write .
pnpm typecheck           # tsc --noEmit + svelte-check across all packages
pnpm test                # Vitest unit + architectural boundary tests
pnpm build               # Build @inkshine/ui, @inkshine/shell, and @inkshine/host-server
pnpm build:host-server   # Build @inkshine/host-server only
pnpm stage:desktop       # Stage desktop app bundle into dist/desktop-app/
pnpm dev                 # Start Vite UI dev server (uses in-memory browser demo bridge)
pnpm start .             # Launch Inkshine Desktop on the current directory
pnpm bench               # Editor latency & byte-safety benchmark (tests/bench-editor.mjs)
pnpm notices             # Regenerate THIRD_PARTY_NOTICES.md from package manifests
pnpm clean               # Remove dist/ build outputs
```

---

## End-to-End Testing

### Desktop Electron E2E

```bash
pnpm test:e2e            # Offscreen rootless Podman container on Linux; direct in CI / macOS / Windows
pnpm test:e2e:container  # Force running inside the headless Podman container (INKSHINE_E2E_REBUILD=1 rebuilds image)
pnpm test:e2e:host       # Force running directly on your active host display (or INKSHINE_E2E_HOST=1)
```

On Linux desktops, `pnpm test:e2e` builds and caches `localhost/inkshine-e2e:<hash>` from [`tests/container/Containerfile.e2e`](../tests/container/Containerfile.e2e), mounts the repository read-only, and runs `xvfb-run` inside `--read-only --network=none` so tests never open windows or steal keyboard focus.

> **Note:** When launching Electron from an Electron-hosted terminal (e.g., VS Code or T3 Code), `ELECTRON_RUN_AS_NODE=1` may be set in the environment. Both `packages/shell/bin/inkshine.mjs` and `tests/e2e-electron.mjs` strip `ELECTRON_RUN_AS_NODE` automatically.

### Android E2E

```bash
pnpm test:e2e:android            # Headless Android 15 x86_64 emulator in rootless Podman + /dev/kvm (falls back to Waydroid/ADB)
pnpm test:e2e:android:container  # Always run inside rootless Podman + /dev/kvm (includes live container sshd opt-in checks)
pnpm test:e2e:android:waydroid   # Run directly against host Waydroid or --serial <adb-serial>
```

---

## Building Desktop Packages

### Local Checkout Install (Linux)

```bash
scripts/install-local.sh              # builds, symlinks ~/.local/bin/is and inkshine, installs .desktop & icons
scripts/install-local.sh --uninstall
```

### Release Installers (Linux, macOS, Windows & Arch)

Packaging dependencies live in the isolated [`packaging/`](../packaging) directory so regular `pnpm install` runs stay fast and never pull Electron binaries:

```bash
pnpm build
pnpm stage:desktop
pnpm --dir packaging install --frozen-lockfile
pnpm --dir packaging run dist:linux   # AppImage + .deb -> release/
pnpm --dir packaging run dist:mac     # arm64/x64 .dmg + .zip -> release/
pnpm --dir packaging run dist:win     # x64 NSIS + portable .exe -> release/
```

For Arch Linux / Omarchy, see [`packaging/arch/PKGBUILD`](../packaging/arch/PKGBUILD), which packages Inkshine + `is` + `inkshine-host` against the system `electron` and `nodejs` packages.

---

## Building Android Locally

### Recommended: Rootless Podman (Zero Host SDK Install)

If you have `podman` installed, build APKs and run Kotlin unit tests inside [`android/Containerfile`](../android/Containerfile) without installing JDK or the Android SDK on your host:

```bash
pnpm install
pnpm android:build          # syncs UI/host assets, runs Kotlin unit tests, outputs debug APK
pnpm android:build:release  # builds release APK (signed if ANDROID_KEYSTORE_* env vars are set)
```

Both commands copy the versioned APK to `release/Inkshine-<version>-android-universal[-unsigned|-debug].apk` matching GitHub Release artifact names (`Inkshine-<version>-android-universal.apk` for signed release, `-unsigned.apk` for unsigned release, `-debug.apk` for debug), while keeping Gradle's raw output in `android/app/build/outputs/apk/` untouched.

Install & launch the debug APK in Waydroid:

```bash
waydroid app install release/Inkshine-<version>-android-universal-debug.apk
waydroid app launch dev.inkshine.app.debug
```

### Alternative: Direct Host Toolchain (Linux / Arch Linux)

Install JDK 17, Gradle `8.11.1` (AGP `8.7.3` requires Gradle 8.9–8.14 rather than Gradle 9.x), and Android SDK command-line tools:

```bash
# Example using mise for exact JDK 17 + Gradle 8.11.1 alongside Arch android-tools
mise use -g java@temurin-17 gradle@8.11.1
# Install Android SDK platform 35 + build-tools 35.0.0 via sdkmanager, then set ANDROID_HOME
```

Sync the Vite UI and `host-server` bundles into Android assets and build the APK:

```bash
pnpm install
pnpm android:sync-assets
gradle -p android testDebugUnitTest assembleDebug
```

Debug APK output: `android/app/build/outputs/apk/debug/app-debug.apk`.

---

## CI, Release Workflows & Android Signing

- **Desktop & Core CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):** Runs `pnpm check` and `pnpm audit --prod --audit-level=high` across Ubuntu, macOS, and Windows, plus headless Electron E2E on Ubuntu (`CI=true` with `xvfb-run --auto-servernum` and `INKSHINE_E2E_NO_SANDBOX=1 INKSHINE_E2E_DISABLE_GPU=1`).
- **Android CI ([`.github/workflows/android.yml`](../.github/workflows/android.yml)):** Runs `pnpm android:sync-assets` and `gradle -p android testDebugUnitTest assembleDebug` on Android/editor/host changes.
- **Tag Releases ([`.github/workflows/release.yml`](../.github/workflows/release.yml)):** Triggered on semver `v*` tags to validate tag format, verify tests/audits, build Linux/macOS/Windows desktop installers, signed Android APK, and standalone `inkshine-host.cjs`, stamp `pkgver` and the tag tarball checksum into the published `PKGBUILD`, generate `SHA256SUMS.txt`, extract release notes from `CHANGELOG.md` via [`scripts/extract-release-notes.mjs`](../scripts/extract-release-notes.mjs) (falling back to `--generate-notes` if no matching section exists), and create a draft GitHub Release via `gh release create --repo "${GITHUB_REPOSITORY}"`.
- **F-Droid Readiness:** Zero Google Play Services dependencies, no `MANAGE_EXTERNAL_STORAGE`, no binary `gradle-wrapper.jar` in git, and `dependenciesInfo { includeInApk = false }` enabled for deterministic builds.

### Signed Android Release APKs

All four repository secrets below are required for tagged releases (`refs/tags/v*`; release builds fail closed if signing credentials are missing on tag pushes):

- `ANDROID_KEYSTORE_BASE64`: `base64 -w0 inkshine-release.jks`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Generate a keystore locally (keep the `.jks` outside the repository, e.g., `~/.local/share/inkshine-signing/inkshine-release.jks` with `chmod 600`, plus a backup in your password manager):

```bash
mkdir -p ~/.local/share/inkshine-signing && chmod 700 ~/.local/share/inkshine-signing
keytool -genkeypair -v -keystore ~/.local/share/inkshine-signing/inkshine-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias inkshine
```

To run a signed local release build (`pnpm android:build:release`) without putting passwords in shell history or your interactive shell environment, use `ANDROID_KEYSTORE_PATH` (a file path on disk; `~/` is supported — `ANDROID_KEYSTORE_BASE64` is only for CI). Set the path and alias before reading from `/dev/tty`, and pass `-- --signed` so the build fails closed if anything is missing:

```bash
(
  export ANDROID_KEYSTORE_PATH="$HOME/.local/share/inkshine-signing/inkshine-release.jks"
  export ANDROID_KEY_ALIAS="inkshine"
  read -rs -p "Keystore password: " ANDROID_KEYSTORE_PASSWORD </dev/tty; echo
  export ANDROID_KEYSTORE_PASSWORD
  export ANDROID_KEY_PASSWORD="$ANDROID_KEYSTORE_PASSWORD"
  pnpm android:build:release -- --signed
)
```

`pnpm android:build:release` prints a secret-free signing status checklist (`SIGNED` vs `UNSIGNED`, keystore path found/missing, alias, and `set`/`missing` for each password) before starting Gradle, and fails closed if `--signed` is passed or any signing variable is partially configured.
