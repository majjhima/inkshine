#!/usr/bin/env bash
# Install `is` and `inkshine` for the current user, running from this checkout.
# After `git pull`, run `pnpm build` (or this script again) to update.
# Usage: scripts/install-local.sh [--uninstall]
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin_dir="${XDG_BIN_HOME:-$HOME/.local/bin}"
data_dir="${XDG_DATA_HOME:-$HOME/.local/share}"
app_dir="$data_dir/applications"
icon_root="$data_dir/icons/hicolor"
launcher="$repo/packages/shell/bin/inkshine.mjs"

if [[ "${1:-}" == "--uninstall" ]]; then
  for name in is inkshine; do
    # Only remove links that point at an inkshine launcher, never someone else's `is`.
    [[ -L "$bin_dir/$name" && "$(readlink "$bin_dir/$name")" == */inkshine.mjs ]] && rm "$bin_dir/$name"
  done
  rm -f "$app_dir/inkshine.desktop" "$icon_root/scalable/apps/inkshine.svg"
  for sz in 512x512 256x256 128x128 64x64 48x48 32x32; do
    rm -f "$icon_root/$sz/apps/inkshine.png"
  done
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$icon_root" 2>/dev/null || true
  command -v update-desktop-database >/dev/null && update-desktop-database "$app_dir" 2>/dev/null || true
  echo "inkshine uninstalled."
  exit 0
fi

for name in is inkshine; do
  target="$bin_dir/$name"
  if [[ -e "$target" && ! -L "$target" ]]; then
    echo "Refusing to replace $target (not a symlink)." >&2
    exit 1
  fi
done

(cd "$repo" && pnpm install --frozen-lockfile && pnpm build)

mkdir -p "$bin_dir" "$app_dir" "$icon_root/scalable/apps" "$icon_root/512x512/apps"
ln -sfn "$launcher" "$bin_dir/is"
ln -sfn "$launcher" "$bin_dir/inkshine"

cp "$repo/packages/shell/assets/inkshine.svg" "$icon_root/scalable/apps/inkshine.svg"
cp "$repo/packages/shell/assets/inkshine.png" "$icon_root/512x512/apps/inkshine.png"
if command -v rsvg-convert >/dev/null; then
  for px in 256 128 64 48 32; do
    mkdir -p "$icon_root/${px}x${px}/apps"
    rsvg-convert -w "$px" -h "$px" "$repo/packages/shell/assets/inkshine.svg" -o "$icon_root/${px}x${px}/apps/inkshine.png"
  done
fi

# Absolute Exec path so app launchers work even when ~/.local/bin is not on their PATH.
sed "s|^Exec=inkshine|Exec=$bin_dir/inkshine|" "$repo/packages/shell/assets/inkshine.desktop" >"$app_dir/inkshine.desktop"
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$icon_root" 2>/dev/null || true
command -v update-desktop-database >/dev/null && update-desktop-database "$app_dir" 2>/dev/null || true

echo "Installed: $bin_dir/is, $bin_dir/inkshine, $app_dir/inkshine.desktop, $icon_root/scalable/apps/inkshine.svg"
case ":$PATH:" in *":$bin_dir:"*) ;; *) echo "Note: add $bin_dir to your PATH." ;; esac
