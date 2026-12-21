# Remote Hosts & Built-in SSH

Inkshine separates its browser-pure editor/UI (`@inkshine/contracts`, `@inkshine/editor-core`, `@inkshine/ui`) from OS host adapters, allowing **both Inkshine Desktop** (Windows, macOS, and Linux via an embedded pure-JS `ssh2` client) and **Inkshine Android** (via an embedded `mwiede/jsch` + `bcprov-jdk18on` SSH client) to connect directly to remote workspaces powered by `@inkshine/host-server` (`inkshine-host.cjs`).

Remote connections provide full remote filesystem browsing, live file watching (SSE), Git diff/review (`@inkshine/git-diff` + `@inkshine/review-store`), and `ripgrep` search while keeping your editor settings and hot-exit state local.

---

## Security & Opt-In Policy

Remote SSH host access is **disabled by default** (`remoteHostEnabled: false` and `remoteAllowedRoots: []` in `settings.json`):

- Incoming SSH sessions pass `--require-opt-in`, so `inkshine-host` refuses to start unless you explicitly enabled remote access on that machine.
- Remote clients are confined to folders listed in `remoteAllowedRoots` (and their subdirectories) unless `remoteAllowAnyFolder: true` is explicitly set locally.
- Remote clients cannot change `remoteHostEnabled`, `remoteAllowedRoots`, or `remoteAllowAnyFolder` over the network (`settings.save` strips host policy fields from remote requests).
- Each SSH connection generates a fresh per-session 256-bit Bearer token passed over `stdin`, tunnels HTTP + SSE inside the SSH session, and sends EOF on disconnect (`--exit-on-stdin-eof`) so the remote `inkshine-host` process terminates cleanly with zero stray background servers.

### Restricted `authorized_keys` Entries

When you generate or select an SSH key with a stored public key in **Host & Storage**, Inkshine builds a single-line restricted OpenSSH `authorized_keys` entry:

```text
restrict,port-forwarding,permitopen="127.0.0.1:*",command="<escaped inkshine-host launch command>" <public-key>
```

- **`restrict` + `port-forwarding,permitopen="127.0.0.1:*"`:** Disables PTYs, X11, agent forwarding, user-rc, and arbitrary port forwards while allowing the single loopback forward Inkshine's SSH tunnel needs to reach the ephemeral `127.0.0.1:0` HTTP + SSE port opened by `inkshine-host`.
- **Forced `command="..."` without `--workspace`:** Locks the key strictly to launching `inkshine-host` (with `--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready`) and never references `$SSH_ORIGINAL_COMMAND`, preventing command injection.
- **Automatic workspace opening:** Because the forced command starts `inkshine-host` without `--workspace`, Inkshine sends `workspaces.open` over the authenticated tunnel right after connecting whenever a profile specifies a workspace folder or remembers a previously opened folder (`lastWorkspace`). If that folder is outside `remoteAllowedRoots`, the connection stays open so you can choose an allowed folder.
- **UI copy controls:** Use **Copy authorized_keys Entry** (or toggle **View authorized_keys** / **Hide authorized_keys**) in **Host & Storage → SSH Host (Built-in Client)**, or use **Copy Raw Public Key** if you need the unrestricted public key line.

---

## Built-in SSH Host Setup (Windows, macOS, Linux & Servers)

### 1. Enable & Allow Folders on the Host Machine

#### Desktop Inkshine (Windows NSIS/Portable, macOS `.app`/`.dmg`, Linux `.AppImage`/`.deb`/Arch)
1. Click the host badge in the status bar (`Local` / `Host: On`), or press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS) and run **Host: Remote Connections & SSH…** (or **Remote Host: Enable SSH Access** / **Remote Host: Add Allowed Folder…**).
2. Enable **Remote SSH Access** under **This Machine as Remote Host (Server Settings)** and add one or more **Allowed Remote Folders** (or check **Allow any folder on this machine (unrestricted)** if unrestricted access is desired).
3. Inkshine saves `remoteHostEnabled` / `remoteAllowedRoots` in central settings (`settings.json`) and installs a lightweight launcher shim pointing at its bundled `inkshine-host.cjs` + Electron runtime (`ELECTRON_RUN_AS_NODE=1` — no separate Node.js install needed on macOS `.app`, Linux `.deb`/`.AppImage`, or Windows NSIS):
   - **Linux / macOS:** `~/.local/bin/inkshine-host`
   - **Windows:** `%USERPROFILE%\.local\bin\inkshine-host.cmd`
4. Disabling **Remote SSH Access** removes the managed shim and `--require-opt-in` blocks incoming SSH starts.

#### Headless Linux / Arch / CLI Server

Standalone `inkshine-host.cjs` (a single self-contained Node.js 20+ bundle with zero `node_modules` dependencies) is published on [GitHub Releases](https://github.com/majjhima/inkshine/releases):

```bash
inkshine-host --enable-remote --allow-root ~/Notes --allow-root ~/Projects
```
Available host-policy CLI flags:
- `--enable-remote` / `--disable-remote`
- `--allow-root <dir>` / `--remove-root <dir>`
- `--allow-any-folder` / `--restrict-folders`
- `--list-roots`

*(Arch Linux / Omarchy packages install `/usr/bin/inkshine-host` system-wide automatically.)*

#### Headless / Immutable Linux (Podman Quadlet + Tailscale Serve)

For headless or immutable servers such as Fedora uCore, the cleanest setup runs OpenSSH and `inkshine-host` inside a single rootless Podman container behind `tailscale serve`. Because `sshd` and `inkshine-host` share the container's loopback network:
- **Zero host setup:** No Node.js install, host `sshd` changes, or `~/.local/bin/inkshine-host` shim is needed on the host.
- **Tighter isolation:** Inkshine only sees the folders you explicitly bind-mount under `/workspace`, and never needs `--network=host`.
- **Per-session SSH security:** Every Inkshine connection passes a fresh 256-bit Bearer token over `stdin`, tunnels HTTP + SSE over `127.0.0.1`, and exits `inkshine-host` on disconnect.

##### 1. Save a `Containerfile` in a build directory and build the image

This downloads `inkshine-host.cjs` from [GitHub Releases](https://github.com/majjhima/inkshine/releases):

```dockerfile
FROM docker.io/library/node:22-alpine

ARG INKSHINE_HOST_URL=https://github.com/majjhima/inkshine/releases/latest/download/inkshine-host.cjs

RUN apk add --no-cache openssh-server git ripgrep curl \
 && deluser --remove-home node \
 && (delgroup node 2>/dev/null || true) \
 && addgroup -g 1000 inkshine \
 && adduser -D -u 1000 -G inkshine -s /bin/sh inkshine \
 && sed -i 's/^inkshine:!/inkshine:*/' /etc/shadow \
 && mkdir -p /home/inkshine/.ssh /home/inkshine/.config/inkshine /home/inkshine/.local/share/inkshine /home/inkshine/.cache/inkshine /etc/ssh/host_keys /workspace \
 && chmod 700 /home/inkshine/.ssh \
 && chown -R inkshine:inkshine /home/inkshine /workspace \
 && curl -fsSL "$INKSHINE_HOST_URL" -o /usr/local/bin/inkshine-host \
 && chmod 755 /usr/local/bin/inkshine-host

RUN cat <<'EOF' > /etc/ssh/sshd_config
Port 2222
ListenAddress 0.0.0.0
HostKey /etc/ssh/host_keys/ssh_host_ed25519_key
PidFile /tmp/sshd.pid
PermitRootLogin no
AllowUsers inkshine
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthorizedKeysFile .ssh/authorized_keys .ssh/authorized_keys.d/*
AllowTcpForwarding local
PermitOpen 127.0.0.1:*
X11Forwarding no
AllowAgentForwarding no
PermitTunnel no
EOF

RUN cat <<'EOF' > /usr/local/bin/entrypoint.sh
#!/bin/sh
set -eu
if [ ! -f /etc/ssh/host_keys/ssh_host_ed25519_key ]; then
  ssh-keygen -t ed25519 -N "" -f /etc/ssh/host_keys/ssh_host_ed25519_key >/dev/null
fi
mkdir -p /home/inkshine/.config/inkshine /home/inkshine/.local/share/inkshine /home/inkshine/.cache/inkshine
chown -R inkshine:inkshine /home/inkshine/.config /home/inkshine/.local /home/inkshine/.cache
if [ ! -f /home/inkshine/.config/inkshine/settings.json ]; then
  su -s /bin/sh inkshine -c '/usr/local/bin/inkshine-host --enable-remote --allow-root /workspace'
fi
exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config
EOF
RUN chmod 755 /usr/local/bin/entrypoint.sh

EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
```

```bash
podman build -t localhost/inkshine-host:latest .
```

##### 2. Create the rootless Podman Quadlet at `~/.config/containers/systemd/inkshine-host.container`

Named volumes persist your SSH host key fingerprint across rebuilds, `UserNS=keep-id:uid=1000,gid=1000` preserves file and `git` ownership, and `SecurityLabelDisable=true` avoids SELinux relabeling your project directories:

```ini
[Unit]
Description=Inkshine Host SSH Container

[Container]
Image=localhost/inkshine-host:latest
User=0
UserNS=keep-id:uid=1000,gid=1000
SecurityLabelDisable=true
PublishPort=127.0.0.1:2222:2222
Volume=inkshine-ssh-keys:/etc/ssh/host_keys
Volume=inkshine-config:/home/inkshine/.config/inkshine
Volume=inkshine-data:/home/inkshine/.local/share/inkshine
Volume=%h/.ssh/authorized_keys:/home/inkshine/.ssh/authorized_keys:ro
Volume=%h/Projects:/workspace/Projects

[Service]
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

*(Note: On Ignition-provisioned Fedora CoreOS / uCore hosts, your public keys may live in `%h/.ssh/authorized_keys.d/` rather than `%h/.ssh/authorized_keys` — mount that path to `/home/inkshine/.ssh/authorized_keys.d:ro` instead.)*

##### 3. Enable lingering and start the user service

```bash
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user start inkshine-host
```

##### 4. Publish the container's loopback SSH port over Tailscale

Create a per-host Tailscale Service endpoint so it doesn't collide with the host's own SSH port or other hosts on your tailnet:

```bash
tailscale serve --service=svc:inkshine-$(hostname -s) --bg --tcp=22 tcp://127.0.0.1:2222
```

*(If you are not using Tailscale Services, you can expose it on an alternate port on the host's tailnet IP instead: `tailscale serve --bg --tcp=2222 tcp://127.0.0.1:2222`.)*

##### 5. Connect from Inkshine

In Inkshine Desktop or Android, open **Host & Storage → SSH Host (Built-in Client)**, connect to `inkshine@inkshine-<hostname>.<tailnet>.ts.net` (or port `2222` on your machine hostname if not using a Tailscale Service), and leave the workspace blank or enter `/workspace`.

### 2. Connect from Inkshine (Desktop or Android)

1. Ensure an OpenSSH server is running on the target host (macOS *System Settings → General → Sharing → Remote Login*, Windows *Optional Features → OpenSSH Server*, Linux `sshd`, or Termux `sshd`).
2. Open **Host & Storage** from the status bar host badge, **Host / Remote…** in the Workspace Selector, or the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P` → **Host: Remote Connections & SSH…** on Desktop; **Host: Connection, SSH & Termux…** on Android) → **SSH Host (Built-in Client)**.
3. Optionally **Import Key…** to import an OpenSSH private key (Android encrypts keys via Android Keystore AES-GCM; Desktop also supports your OS SSH agent and `~/.ssh` defaults) and **Import `~/.ssh/config`…** to load host aliases, ports, and `ProxyJump` bastions.
4. Enter `user@host[:port]` (or select an imported profile), optionally specify a **Remote workspace folder** (leave blank to reuse the last folder opened on that host or browse the host's configured **Allowed Remote Folders** after connecting), and click **Connect SSH**. Inkshine remembers the last folder opened over SSH (`lastWorkspace`) on the profile and automatically selects it upon reconnect.
5. On first connection to a host, verify the **SHA-256 host key fingerprint** and choose **Trust & Connect** (stored in `known_hosts`; changed host keys are blocked unless explicitly forgotten).
6. Disconnecting or closing the window/app closes the SSH `stdin` pipe and cleanly terminates the remote `inkshine-host` process.

---

## Direct Remote Host (Tailscale Serve & Manual SSH Tunnel)

If you prefer connecting to a persistent `inkshine-host` instance rather than spawning over SSH on demand, use HTTPS via Tailscale Serve or a manual SSH loopback tunnel.

> **Android TLS rule:** Android's [`network_security_config.xml`](../android/app/src/main/res/xml/network_security_config.xml) and app-level URL validation block cleartext HTTP everywhere except loopback (`127.0.0.1`, `localhost`, or `[::1]`). Use `https://` for any non-loopback host.

### Option A: Tailscale Serve (HTTPS + Bearer Token)
On your desktop or server (after enabling remote access via `inkshine-host --enable-remote --allow-root <folder>`), store a generated token in a `0600` file so it does not appear in process arguments:
```bash
install -m 600 /dev/null ~/.config/inkshine/remote-token
openssl rand -hex 32 > ~/.config/inkshine/remote-token
node packages/host-server/dist/inkshine-host.cjs \
  --require-opt-in \
  --host 127.0.0.1 \
  --port 48731 \
  --token-file ~/.config/inkshine/remote-token
tailscale serve --https=443 http://127.0.0.1:48731
```
In Inkshine → **Host & Storage** → **Remote Host (Tailscale / Manual Tunnel)**, enter `https://<machine>.<tailnet>.ts.net` and the contents of `~/.config/inkshine/remote-token`.

### Option B: Manual SSH Loopback Tunnel
On your desktop or server, start `inkshine-host` bound to loopback (`127.0.0.1:48731`) with `--require-opt-in --token-file ~/.config/inkshine/remote-token`, then open a tunnel from the client machine (e.g., Termux with `pkg install -y openssh`, or any OpenSSH client):
```bash
ssh -fN -L 127.0.0.1:48732:127.0.0.1:48731 <user>@<host>
```
In Inkshine → **Host & Storage** → **Remote Host (Tailscale / Manual Tunnel)**, enter `http://127.0.0.1:48732` and the host's Bearer token. Traffic stays encrypted by SSH and loopback-only on both ends (`http://` URLs targeting non-loopback addresses are rejected on Android).
