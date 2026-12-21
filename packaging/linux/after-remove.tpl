#!/bin/bash

CLI_BIN='/opt/${sanitizedProductName}/resources/bin/inkshine-cli.sh'
APP_BIN='/opt/${sanitizedProductName}/${executable}'

# Delete the links to the binaries
# update-alternatives --remove <name> <path>: 'path' must be the registered alternative binary,
# not the generic symlink — see https://man7.org/linux/man-pages/man1/update-alternatives.1.html
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' "$CLI_BIN" || true
    update-alternatives --remove '${executable}' "$APP_BIN" || true
    update-alternatives --remove 'is' "$CLI_BIN" || true
    update-alternatives --remove 'is' "$APP_BIN" || true
else
    rm -f '/usr/bin/${executable}'
fi

# Clean up direct `is` symlink only if it still points into this Inkshine install.
if [ -L '/usr/bin/is' ]; then
    IS_TARGET="`readlink '/usr/bin/is'`"
    case "$IS_TARGET" in
        /opt/${sanitizedProductName}/*)
            rm -f '/usr/bin/is'
            ;;
    esac
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Remove and unload apparmor profile.
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  # Unload the profile from the running kernel before deleting the file so the
  # policy is not left enforced until the next reboot.  Mirror the chroot guard
  # used in the after-install script — live AppArmor operations are not
  # meaningful inside a chroot.
  # https://wiki.debian.org/AppArmor/HowToUse
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
