# Inkshine on Android

Inkshine ships as a standalone Android application (`dev.inkshine.app`) wrapping the browser-pure CodeMirror 6 + Svelte 5 editor inside a lightweight native Kotlin WebView shell (`android/`).

## Storage & Host Modes on Android

Android enforces strict app sandboxing and W^X / SELinux rules on API 29+, preventing regular apps from directly executing binaries inside Termux's private prefix. Inkshine supports three complementary storage/host modes behind `InkshineHostBridge`:

1. **Local Storage (SAF) — Works Out of the Box:**
   - Uses Android's Storage Access Framework (`OpenDocumentTree` + `DocumentsContract`) to edit any local folder offline without requiring Termux or `MANAGE_EXTERNAL_STORAGE`.
   - Settings, hot-exit sessions, trash backups, and AI review comments live inside Inkshine's private app directory (preserving Zero Repo Pollution).
   - Preserves CRLF line endings and checks SHA-256 hashes before saves to detect external conflicts.

2. **Termux Loopback Host (`@inkshine/host-server`) — On-Device `git` & `rg`:**
   - Runs a lightweight Node HTTP + SSE loopback host (`inkshine-host.cjs` on `127.0.0.1:48731` with a per-session 256-bit Bearer token) directly inside Termux.
   - Reuses `@inkshine/workspace-fs`, `@inkshine/git-diff`, and `@inkshine/review-store` with real Termux `git`, `rg`, `fs.watch` live-reloads, and shared `~/.local/share/inkshine/reviews/` for Termux AI coding agents.
   - Auto-started in the background via `com.termux.RUN_COMMAND`.

3. **Remote Hosts & Built-in SSH — Desktops & Servers (Zero Termux Required):**
   - Includes an embedded pure-JVM SSH client (`mwiede/jsch` + `bcprov-jdk18on` with Android Keystore key wrapping and strict TOFU `known_hosts`) as well as direct HTTPS (Tailscale Serve) and SSH tunnel support.
   - Connects directly to opt-in Inkshine Desktop hosts (Windows, macOS, Linux) or headless Linux servers running `inkshine-host`. See the [Remote Hosts & Built-in SSH Guide](remote-hosts.md) for host setup and connection instructions.

---

## SSH Key Agent & Biometric Unlock

In **Host & Storage** → **SSH Host (Built-in Client)**, Android bundles a RAM-only SSH Key Agent and optional Android Keystore protection:

- **In-Memory SSH Key Agent:** Unlocked private keys stay solely in RAM — passphrases are never written to disk, preferences, logs, or WebView storage. Configure **Auto-lock** TTL (`5 min`, `15 min`, `1 hour`, or `Until app closes`), optionally enable **Lock keys when screen turns off**, or tap **Lock** / **Lock All Keys** at any time.
- **Biometric / Device Lock Unlock:** On devices with biometrics or a PIN/pattern/password lock, enable **Unlock with Biometric / Device Lock** when generating a key or tap **Enable Biometric** on an encrypted key. Connecting or tapping **Unlock (Biometric)** prompts Android's `BiometricPrompt` via a timed `AndroidKeyStore` key (`15 s` validity). Locking a key manually requires re-authentication on the next unlock. If device biometric credentials are invalidated, biometric unlock is cleared and passphrase keys fall back to passphrase entry.
- **In-App Ed25519 Key Generation & Restricted `authorized_keys`:** Tap **Generate Key…** to create an Ed25519 key pair directly on-device. Inkshine immediately displays a single-line restricted OpenSSH `authorized_keys` entry (`restrict,port-forwarding,permitopen="127.0.0.1:*",command="..." <pubkey>`) for both generated and existing keys with a stored public key — tap **Copy authorized_keys Entry** (or toggle **View authorized_keys** / **Hide authorized_keys**) to paste it into `~/.ssh/authorized_keys` on your host. The forced `command="..."` omits `--workspace` and never references `$SSH_ORIGINAL_COMMAND`, locking the key to `inkshine-host` only; `permitopen="127.0.0.1:*"` is required so Inkshine's SSH tunnel can forward traffic to the ephemeral loopback port opened by `inkshine-host`. Profile workspaces still open automatically via the `workspaces.open` RPC after the tunnel connects. **Copy Raw Public Key** remains available as a secondary button if you need the bare `ssh-ed25519 …` line. Biometric-only keys (biometric enabled with no passphrase) are stored **exclusively** in an `AndroidKeyStore`-wrapped `.bio` blob with no `.enc` fallback; deleting the key removes both `.enc` and `.bio` blobs. Removing an SSH key requires inline confirmation (listing any saved profiles that will be unlinked), and deleting an Inkshine-generated key permanently destroys its private key (it cannot be recovered or re-imported), whereas imported keys leave the original external file untouched.
- **Disconnect Edit-Lock & Auto-Reconnect:** When an active SSH session drops (for example after the screen locks, the network switches, or the key agent locks), Inkshine keeps open tabs, cursor positions, scroll offsets, and unsaved edits intact, switches the editor into a byte-safe read-only lock with a top **Reconnect** banner, and opens the reconnect prompt. When returning to the app on resume, Inkshine automatically triggers reconnect (and `BiometricPrompt` when biometric unlock is configured) or focuses passphrase/password entry so you can resume editing without losing work. You can also dismiss the dialog with **View Read-Only** to keep reading while locked, or disconnect cleanly from **Disconnect** or **Host & Storage…**.
- **Remembered SSH Workspace Folder:** Inkshine remembers the last folder opened over SSH (stored per SSH profile and connection target without bleeding across different SSH hosts) and automatically selects it upon reconnect when the workspace field is left blank.

---

## Termux Setup Prerequisites

1. **Install the F-Droid or GitHub build of Termux** (the legacy Google Play build has stale repositories and cannot install current Node/`ripgrep` packages).
2. **Allow background commands on Android 10–17 (especially Samsung One UI):**
   - *Settings → Apps → Termux → **Appear on top*** → **Allow**
   - *Settings → Apps → Termux → **Battery*** → **Unrestricted** (and keep Termux out of Sleeping / Deep sleeping apps)
3. Open **Host & Storage** in Inkshine (tap the host badge in the status bar, **`Host / Remote…`** in the Workspace Selector, **`SSH / Termux / Remote Host…`** on the start screen, or Command Palette → **`Host: Connection, SSH & Termux…`**) and tap **1-Time Setup** → **Copy Command**. Inkshine serves the bundled `inkshine-host.cjs` locally on loopback, so pasting the copied command into Termux:
   - Upgrades base packages (`pkg upgrade -y`) so shared libraries like `libicu` match `nodejs`
   - Installs `nodejs`, `git`, and `ripgrep`
   - Appends `allow-external-apps=true` safely to `~/.termux/termux.properties` and runs `termux-reload-settings`
   - Downloads `~/.local/share/inkshine/inkshine-host.cjs` and verifies `node -v`
   - Runs `termux-setup-storage` if `~/storage/shared` does not exist yet (granting access to `/sdcard`)
4. Approve Android's storage permission dialog (if shown), restart Termux (`exit` and reopen), then return to Inkshine and tap **Grant RUN_COMMAND Permission** (if prompted) → **Connect & Auto-Start**.

---

## Mobile Editing Tips

- **Overlay Drawer:** Tap `☰` to open/close Files, Search, and Changes; the drawer closes automatically after selecting a file or diff.
- **File Actions on Touch:** Tap `⋯` on any file or folder row to reveal New File, Rename, and Trash actions.
- **Touch Accessory Toolbar:** Appears above the soft keyboard with `Esc` (for Vim), `Tab`, arrow keys, `:`, `/`, `Undo`/`Redo`, `Save`, `Find`, `Link` (follow Markdown/wikilink under cursor), `#`, task checkboxes, `**`, `` ` ``, fences, `[[]]`, and keyboard dismiss.
- **Back Navigation:** Hardware/gesture Back dismisses dialogs → drawer → diff viewer → navigation history before exiting the app.

---

## Installing & Updating on Android

- **GitHub Releases:** Download `Inkshine-<version>-android-universal.apk` from [GitHub Releases](https://github.com/majjhima/inkshine/releases).
- **Obtainium:** Add `https://github.com/majjhima/inkshine` in Obtainium to track `.apk` assets from GitHub Releases automatically.
- **Building from Source / Signing Releases:** See [Development, Building & Packaging](development.md) for rootless Podman builds, local Gradle toolchain instructions, headless Android 15 emulator E2E tests, and release keystore configuration.
