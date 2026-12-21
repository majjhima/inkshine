<script lang="ts">
  import { untrack } from "svelte";
  import { modalFocus } from "../lib/modal-focus.ts";
  import type {
    DirectoryEntry,
    EditorSettings,
    HostConnectionAdapter,
    HostConnectionState,
    SshAgentStatus,
    SshHostKeyChallenge,
    SshHostProfile,
    SshKeyInfo,
    SshRemotePlatform,
    WindowControlAdapter,
    WorkspaceAdapter,
  } from "@inkshine/contracts";

  interface Props {
    open: boolean;
    connection: HostConnectionAdapter;
    workspace: WorkspaceAdapter;
    state: HostConnectionState;
    currentRoot: string | null;
    platform?: WindowControlAdapter["platform"];
    settings?: EditorSettings;
    onUpdateSettings?: (patch: Partial<EditorSettings>) => Promise<void> | void;
    onPickAllowedFolder?: () => Promise<string | null>;
    onOpenWorkspace: (folderPath: string) => void;
    onPickSafFolder: () => void;
    onClose: () => void;
  }

  let {
    open,
    connection,
    workspace,
    state: connState,
    currentRoot,
    platform,
    settings,
    onUpdateSettings,
    onPickAllowedFolder,
    onOpenWorkspace,
    onPickSafFolder,
    onClose,
  }: Props = $props();

  let remoteUrl = $state("");
  let remoteToken = $state("");
  let busy = $state(false);
  let feedback = $state<string | null>(null);
  let setupCommand = $state("");
  let showSetup = $state(false);
  let copiedSetup = $state(false);
  let showExternalSshHelper = $state(false);
  let copiedExternalSsh = $state(false);

  // Built-in SSH client state (passphrases/passwords live only in ephemeral state)
  let sshProfiles = $state<readonly SshHostProfile[]>([]);
  let sshKeys = $state<readonly SshKeyInfo[]>([]);
  let sshEditingProfileId = $state<string | undefined>(undefined);
  let sshName = $state("");
  let sshHost = $state("");
  let sshPort = $state(22);
  let sshUsername = $state("");
  let sshKeyId = $state("");
  let sshWorkspace = $state("");
  let sshProxyJump = $state("");
  let sshRemotePlatform = $state<SshRemotePlatform>("auto");
  let sshPassphrase = $state("");
  let sshPassword = $state("");
  let sshSaveOnConnect = $state(true);
  let sshShowAdvanced = $state(false);
  let sshPassphraseNeeded = $state(false);
  let sshChallenge = $state<SshHostKeyChallenge | null>(null);
  let sshRemoteDisabled = $state(false);
  let sshAgentStatus = $state<SshAgentStatus | null>(null);
  let showGenerateSshKey = $state(false);
  let genKeyName = $state("inkshine-android");
  let genKeyPassphrase = $state("");
  let genKeyEnableBiometric = $state(true);
  let copiedPublicKey = $state(false);
  let showAuthorizedKeys = $state(false);
  let copiedAuthorizedKeys = $state(false);
  let confirmingDeleteKeyId = $state<string | null>(null);

  let browsePath = $state("");
  let browseParent = $state<string | null>(null);
  let browseEntries = $state<readonly DirectoryEntry[]>([]);
  let browseBusy = $state(false);
  let browseError = $state<string | null>(null);
  let shimPath = $state("");

  const isDesktop = $derived(
    platform === "linux" || platform === "darwin" || platform === "win32",
  );
  const hostConnected = $derived(
    (connState.mode === "termux" || connState.mode === "ssh" || connState.mode === "remote") &&
      connState.status === "connected",
  );
  const sshSupported = $derived(Boolean(connection.connectSsh));
  const sshAgentSupported = $derived(Boolean(connection.getSshAgentStatus));
  const selectedSshKey = $derived(sshKeys.find((k) => k.id === sshKeyId) ?? null);
  const affectedSshProfiles = $derived(
    selectedSshKey ? sshProfiles.filter((p) => p.keyId === selectedSshKey.id) : [],
  );
  const editingSshProfile = $derived(
    sshEditingProfileId ? (sshProfiles.find((p) => p.id === sshEditingProfileId) ?? null) : null,
  );
  const unlockedKeyCount = $derived(sshAgentStatus?.unlockedKeyIds.length ?? 0);
  const selectedSshKeyUnlocked = $derived(
    Boolean(selectedSshKey?.unlocked) ||
      (Boolean(sshKeyId) && Boolean(sshAgentStatus?.unlockedKeyIds.includes(sshKeyId))),
  );
  const sshAgentTtlPresets = [5, 15, 60, 0] as const;

  const EXTERNAL_SSH_HELPER_CMD =
    "ssh -N -L 127.0.0.1:48732:127.0.0.1:48731 <user>@<host>";
  const REMOTE_HOST_START_CMD =
    "inkshine-host --enable-remote && inkshine-host --host 127.0.0.1 --port 48731";

  function extractErrorText(error: { _tag: string; cause?: string; message?: string }): string {
    if (error._tag === "IoError" && error.cause) return error.cause;
    if ((error._tag === "UnsupportedError" || error._tag === "ValidationError") && error.message) {
      return error.message;
    }
    return `Operation failed: ${error._tag}`;
  }

  async function refreshSshLists() {
    if (!connection.listSshProfiles || !connection.listSshKeys) return;
    const [profilesRes, keysRes, agentRes] = await Promise.all([
      connection.listSshProfiles(),
      connection.listSshKeys(),
      connection.getSshAgentStatus ? connection.getSshAgentStatus() : Promise.resolve(null),
    ]);
    if (profilesRes.ok) sshProfiles = profilesRes.value;
    if (keysRes.ok) sshKeys = keysRes.value;
    if (agentRes?.ok) sshAgentStatus = agentRes.value;
  }

  async function unlockSelectedSshKey() {
    if (!connection.unlockSshKey || !selectedSshKey) return;
    if (selectedSshKey.encrypted && !selectedSshKey.biometricEnabled && !sshPassphrase) {
      sshPassphraseNeeded = true;
      feedback = `Enter passphrase to unlock SSH key "${selectedSshKey.name}".`;
      return;
    }
    busy = true;
    feedback = null;
    const res = await connection.unlockSshKey({
      keyId: selectedSshKey.id,
      passphrase: sshPassphrase || undefined,
    });
    busy = false;
    if (!res.ok) {
      const errText = extractErrorText(res.error);
      if (!selectedSshKey.biometricEnabled || /passphrase/i.test(errText)) {
        sshPassphraseNeeded = true;
      }
      await refreshSshLists();
      feedback = errText;
      return;
    }
    sshAgentStatus = res.value;
    sshPassphrase = "";
    sshPassphraseNeeded = false;
    await refreshSshLists();
    feedback = `Unlocked SSH key "${selectedSshKey.name}" in RAM.`;
  }

  async function generateNewSshKey() {
    if (!connection.generateSshKey) return;
    const cleanName = genKeyName.trim() || "inkshine-android";
    const enableBiometric = Boolean(sshAgentStatus?.biometricAvailable) && genKeyEnableBiometric;
    busy = true;
    feedback = null;
    const res = await connection.generateSshKey({
      name: cleanName,
      enableBiometric,
      passphrase: genKeyPassphrase || undefined,
    });
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    await refreshSshLists();
    sshKeyId = res.value.id;
    confirmingDeleteKeyId = null;
    sshPassphrase = "";
    genKeyPassphrase = "";
    genKeyName = "inkshine-android";
    showGenerateSshKey = false;
    copiedPublicKey = false;
    copiedAuthorizedKeys = false;
    showAuthorizedKeys = true;
    sshPassphraseNeeded =
      res.value.encrypted && !res.value.unlocked && !res.value.biometricEnabled;
    feedback = `Generated Ed25519 SSH key "${res.value.name}".${
      res.value.authorizedKeysEntry
        ? " Copy the restricted authorized_keys entry below into your server's ~/.ssh/authorized_keys."
        : res.value.publicKey
          ? " Copy its public key into your server's authorized_keys."
          : ""
    }`;
  }

  async function enableBiometricForSelectedKey() {
    if (!connection.enableSshKeyBiometric || !selectedSshKey) return;
    if (selectedSshKey.encrypted && !selectedSshKeyUnlocked && !sshPassphrase) {
      sshPassphraseNeeded = true;
      feedback = `Enter passphrase to unlock "${selectedSshKey.name}" before enabling biometric unlock.`;
      return;
    }
    busy = true;
    feedback = null;
    const res = await connection.enableSshKeyBiometric({
      keyId: selectedSshKey.id,
      passphrase: sshPassphrase || undefined,
    });
    busy = false;
    if (!res.ok) {
      const errText = extractErrorText(res.error);
      if (/passphrase/i.test(errText)) sshPassphraseNeeded = true;
      feedback = errText;
      return;
    }
    sshPassphrase = "";
    sshPassphraseNeeded = false;
    await refreshSshLists();
    feedback = `Enabled biometric / device lock unlock for "${res.value.name}".`;
  }

  async function disableBiometricForSelectedKey() {
    if (!connection.disableSshKeyBiometric || !selectedSshKey) return;
    busy = true;
    feedback = null;
    const res = await connection.disableSshKeyBiometric(selectedSshKey.id);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    await refreshSshLists();
    feedback = `Disabled biometric unlock for "${res.value.name}".`;
  }

  async function copySelectedPublicKey() {
    const pubKey = selectedSshKey?.publicKey?.trim();
    if (!pubKey) return;
    try {
      await navigator.clipboard.writeText(pubKey);
      copiedPublicKey = true;
      feedback = `Copied public key for "${selectedSshKey?.name ?? "SSH key"}".`;
      setTimeout(() => {
        copiedPublicKey = false;
      }, 2200);
    } catch {
      feedback = "Clipboard unavailable — unable to copy public key.";
    }
  }

  async function copySelectedAuthorizedKeysEntry() {
    const entry = selectedSshKey?.authorizedKeysEntry?.trim();
    if (!entry) return;
    try {
      await navigator.clipboard.writeText(entry);
      copiedAuthorizedKeys = true;
      feedback = `Copied restricted authorized_keys entry for "${selectedSshKey?.name ?? "SSH key"}".`;
      setTimeout(() => {
        copiedAuthorizedKeys = false;
      }, 2200);
    } catch {
      feedback = "Clipboard unavailable — unable to copy authorized_keys entry.";
    }
  }

  async function lockSelectedSshKey() {
    if (!connection.lockSshKey || !selectedSshKey) return;
    busy = true;
    feedback = null;
    const res = await connection.lockSshKey(selectedSshKey.id);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    sshAgentStatus = res.value;
    sshPassphrase = "";
    await refreshSshLists();
    feedback = `Locked SSH key "${selectedSshKey.name}".`;
  }

  async function lockAllUnlockedSshKeys() {
    if (!connection.lockAllSshKeys) return;
    busy = true;
    feedback = null;
    const res = await connection.lockAllSshKeys();
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    sshAgentStatus = res.value;
    sshPassphrase = "";
    await refreshSshLists();
    feedback = "Locked all SSH keys in RAM.";
  }

  async function updateSshAgentConfig(config: { ttlMinutes?: number; lockOnScreenOff?: boolean }) {
    if (!connection.setSshAgentConfig) return;
    busy = true;
    feedback = null;
    const res = await connection.setSshAgentConfig(config);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    sshAgentStatus = res.value;
    await refreshSshLists();
  }

  function loadProfileIntoForm(profile: SshHostProfile) {
    sshEditingProfileId = profile.id;
    sshName = profile.name;
    sshHost = profile.host;
    sshPort = profile.port;
    sshUsername = profile.username;
    sshKeyId = profile.keyId ?? "";
    confirmingDeleteKeyId = null;
    copiedAuthorizedKeys = false;
    if (!sshKeyId) {
      showAuthorizedKeys = false;
    }
    sshWorkspace = profile.workspace ?? "";
    sshProxyJump = profile.proxyJump ?? "";
    sshRemotePlatform = profile.remotePlatform ?? "auto";
    sshPassphrase = "";
    sshPassword = "";
    sshPassphraseNeeded = false;
    sshChallenge = null;
    sshRemoteDisabled = false;
    if (profile.proxyJump || (profile.remotePlatform && profile.remotePlatform !== "auto")) {
      sshShowAdvanced = true;
    }
  }

  async function loadDirectories(dirPath?: string) {
    if (!workspace.listSubdirectories) return;
    browseBusy = true;
    browseError = null;
    const res = await workspace.listSubdirectories(dirPath);
    browseBusy = false;
    if (res.ok) {
      browsePath = res.value.currentPath;
      browseParent = res.value.parentPath;
      browseEntries = res.value.entries;
    } else {
      browseError = extractErrorText(res.error);
    }
  }

  let wasOpen = false;
  $effect(() => {
    const isOpen = open;
    if (!isOpen) {
      wasOpen = false;
      confirmingDeleteKeyId = null;
      return;
    }
    if (wasOpen) return;
    wasOpen = true;
    untrack(() => {
      feedback = null;
      confirmingDeleteKeyId = null;
      copiedSetup = false;
      copiedExternalSsh = false;
      copiedPublicKey = false;
      showAuthorizedKeys = false;
      copiedAuthorizedKeys = false;
      showGenerateSshKey = false;
      genKeyName = "inkshine-android";
      genKeyPassphrase = "";
      genKeyEnableBiometric = true;
      sshChallenge = null;
      sshRemoteDisabled = false;
      if (connState.mode === "remote" && connState.serverUrl && !remoteUrl) {
        remoteUrl = connState.serverUrl;
      }
      if (connState.status === "error" && connState.mode === "termux") {
        showSetup = true;
      }
      if (connection.getTermuxSetupCommand) {
        void connection.getTermuxSetupCommand().then((cmd) => {
          setupCommand = cmd;
        });
      } else {
        setupCommand = "";
      }
      if (isDesktop && connection.getRemoteHostShimPath) {
        void connection.getRemoteHostShimPath().then((p) => {
          shimPath = p;
        });
      } else {
        shimPath = "";
      }
      if (sshSupported) {
        void refreshSshLists();
      }
      if (hostConnected) {
        void loadDirectories(currentRoot ?? undefined);
      }
    });
  });

  $effect(() => {
    if (
      confirmingDeleteKeyId &&
      (confirmingDeleteKeyId !== sshKeyId || !sshKeys.some((k) => k.id === confirmingDeleteKeyId))
    ) {
      confirmingDeleteKeyId = null;
    }
  });

  async function switchToLocalSaf() {
    if (!connection.useLocalSaf) return;
    busy = true;
    feedback = null;
    const res = await connection.useLocalSaf();
    busy = false;
    if (!res.ok) {
      feedback = `Failed to switch: ${res.error._tag}`;
    }
  }

  async function switchToLocalDesktop() {
    if (!connection.useLocal) return;
    busy = true;
    feedback = null;
    const res = await connection.useLocal();
    busy = false;
    if (!res.ok) {
      feedback = `Failed to switch: ${res.error._tag}`;
    } else {
      browseEntries = [];
      browsePath = "";
      browseParent = null;
    }
  }

  async function addAllowedFolder() {
    if (!settings || !onUpdateSettings || !onPickAllowedFolder) return;
    const picked = await onPickAllowedFolder();
    if (!picked) return;
    const existing = settings.remoteAllowedRoots ?? [];
    if (existing.includes(picked)) {
      feedback = `Folder already allowed: ${picked}`;
      return;
    }
    await onUpdateSettings({ remoteAllowedRoots: [...existing, picked] });
    feedback = `Added allowed folder: ${picked}`;
  }

  async function removeAllowedFolder(folderPath: string) {
    if (!settings || !onUpdateSettings) return;
    const existing = settings.remoteAllowedRoots ?? [];
    await onUpdateSettings({
      remoteAllowedRoots: existing.filter((p) => p !== folderPath),
    });
  }

  async function connectTermux() {
    if (!connection.connectTermux) return;
    busy = true;
    feedback = null;
    const res = await connection.connectTermux({ autoStart: true });
    busy = false;
    if (!res.ok) {
      showSetup = true;
      feedback = extractErrorText(res.error);
      return;
    }
    if (res.value.status === "connected") {
      await loadDirectories();
    } else if (res.value.detail) {
      showSetup = true;
      feedback = res.value.detail;
    }
  }

  async function importSshPrivateKey() {
    if (!connection.importSshKey) return;
    busy = true;
    feedback = null;
    const res = await connection.importSshKey();
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    if (res.value) {
      await refreshSshLists();
      sshKeyId = res.value.id;
      confirmingDeleteKeyId = null;
      sshPassphrase = "";
      copiedAuthorizedKeys = false;
      showAuthorizedKeys = false;
      sshPassphraseNeeded = res.value.encrypted;
      feedback = `Imported SSH key "${res.value.name}" (${res.value.keyType}).`;
    }
  }

  async function deleteSelectedSshKey() {
    if (!connection.deleteSshKey || !sshKeyId) return;
    busy = true;
    feedback = null;
    const res = await connection.deleteSshKey(sshKeyId);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    confirmingDeleteKeyId = null;
    sshKeyId = "";
    sshPassphrase = "";
    sshPassphraseNeeded = false;
    copiedPublicKey = false;
    showAuthorizedKeys = false;
    copiedAuthorizedKeys = false;
    await refreshSshLists();
  }

  async function importSshConfigFile() {
    if (!connection.importSshConfig) return;
    busy = true;
    feedback = null;
    const beforeCount = sshProfiles.length;
    const res = await connection.importSshConfig();
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    sshProfiles = res.value;
    if (res.value.length > 0 && res.value.length >= beforeCount) {
      const first = res.value[0];
      if (first) loadProfileIntoForm(first);
      feedback = `Loaded ${res.value.length} SSH profile(s).`;
    }
  }

  async function saveCurrentSshProfile() {
    if (!connection.saveSshProfile) return;
    const cleanHost = sshHost.trim();
    if (!cleanHost) {
      feedback = "Enter an SSH host (or user@host) first.";
      return;
    }
    busy = true;
    feedback = null;
    const res = await connection.saveSshProfile({
      id: sshEditingProfileId,
      name: sshName.trim() || cleanHost,
      host: cleanHost,
      port: Number(sshPort) || 22,
      username: sshUsername.trim(),
      keyId: sshKeyId || undefined,
      proxyJump: sshProxyJump.trim() || undefined,
      workspace: sshWorkspace.trim() || undefined,
      remotePlatform: sshRemotePlatform,
    });
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    sshEditingProfileId = res.value.id;
    await refreshSshLists();
    feedback = `Saved SSH profile "${res.value.name}".`;
  }

  async function deleteSavedSshProfile(profileId: string) {
    if (!connection.deleteSshProfile) return;
    busy = true;
    feedback = null;
    const res = await connection.deleteSshProfile(profileId);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    if (sshEditingProfileId === profileId) {
      sshEditingProfileId = undefined;
    }
    await refreshSshLists();
  }

  async function connectSshHost(trustFingerprint?: string, profileOverride?: SshHostProfile) {
    if (!connection.connectSsh) return;
    if (profileOverride) {
      loadProfileIntoForm(profileOverride);
    }
    const targetHost = (profileOverride?.host ?? sshHost).trim();
    if (!targetHost) {
      feedback = "Enter a remote host (for example alice@desktop.local or host:port).";
      return;
    }

    busy = true;
    feedback = null;
    sshRemoteDisabled = false;
    if (!trustFingerprint) sshChallenge = null;

    const requestedWorkspace = profileOverride
      ? profileOverride.lastWorkspace?.trim() || profileOverride.workspace?.trim() || undefined
      : sshWorkspace.trim() || undefined;

    const res = await connection.connectSsh({
      profileId: profileOverride?.id ?? sshEditingProfileId,
      name: (profileOverride?.name ?? sshName).trim() || targetHost,
      host: targetHost,
      port: Number(profileOverride?.port ?? sshPort) || 22,
      username: (profileOverride?.username ?? sshUsername).trim() || undefined,
      keyId: (profileOverride?.keyId ?? sshKeyId) || undefined,
      proxyJump: (profileOverride?.proxyJump ?? sshProxyJump).trim() || undefined,
      passphrase: sshPassphrase || undefined,
      password: sshPassword || undefined,
      workspace: requestedWorkspace,
      remotePlatform: profileOverride?.remotePlatform ?? sshRemotePlatform,
      trustFingerprint,
      saveProfile: profileOverride ? false : sshSaveOnConnect,
    });
    busy = false;

    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }

    const out = res.value;
    if (out.connected) {
      sshChallenge = null;
      sshRemoteDisabled = false;
      sshPassphraseNeeded = false;
      sshPassphrase = "";
      sshPassword = "";
      if (out.profileId) sshEditingProfileId = out.profileId;
      await refreshSshLists();

      const activeRoot = await workspace.getWorkspaceRoot();
      if (activeRoot) {
        onOpenWorkspace(activeRoot);
        onClose();
        return;
      }
      await loadDirectories(undefined);
      return;
    }

    if (sshAgentSupported) {
      await refreshSshLists();
    }
    if (out.hostKeyChallenge) {
      sshChallenge = out.hostKeyChallenge;
      return;
    }
    if (out.passphraseRequired) {
      sshPassphraseNeeded = true;
    }
    if (out.remoteHostDisabled) {
      sshRemoteDisabled = true;
    }
    if (out.errorMessage) {
      feedback = out.errorMessage;
    }
  }

  async function disconnectSshSession() {
    if (!connection.disconnectSsh) return;
    busy = true;
    feedback = null;
    const res = await connection.disconnectSsh();
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
    } else {
      browseEntries = [];
      browsePath = "";
      browseParent = null;
    }
  }

  async function forgetKnownHostAndRetryReset() {
    if (!connection.forgetSshKnownHost || !sshChallenge) return;
    busy = true;
    const res = await connection.forgetSshKnownHost(sshChallenge.host, sshChallenge.port);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    sshChallenge = null;
    feedback = "Removed previous host key. Tap Connect SSH again to verify the new fingerprint.";
  }

  async function connectRemoteHost() {
    const trimmedUrl = remoteUrl.trim();
    const trimmedToken = remoteToken.trim();
    if (!trimmedUrl || !trimmedToken) {
      feedback = "Enter both host URL and Bearer token.";
      return;
    }
    busy = true;
    feedback = null;
    const res = await connection.connectRemote(trimmedUrl, trimmedToken);
    busy = false;
    if (!res.ok) {
      feedback = extractErrorText(res.error);
      return;
    }
    if (res.value.status === "connected") {
      await loadDirectories();
    } else if (res.value.detail) {
      feedback = res.value.detail;
    }
  }

  async function copySetupCommand() {
    if (!setupCommand) return;
    try {
      await navigator.clipboard.writeText(setupCommand);
      copiedSetup = true;
      setTimeout(() => {
        copiedSetup = false;
      }, 2200);
    } catch {
      feedback = "Clipboard unavailable — select and copy the command below.";
    }
  }

  async function copyExternalSshCommand() {
    try {
      await navigator.clipboard.writeText(`${EXTERNAL_SSH_HELPER_CMD}\n${REMOTE_HOST_START_CMD}`);
      copiedExternalSsh = true;
      setTimeout(() => {
        copiedExternalSsh = false;
      }, 2200);
    } catch {
      feedback = "Clipboard unavailable — select and copy the SSH command below.";
    }
  }
</script>

{#if open}
  <div class="conn-backdrop" role="presentation" onclick={onClose}>
    <div
      class="conn-box"
      role="dialog"
      aria-modal="true"
      aria-label="Host connection, SSH, and Termux setup"
      tabindex="-1"
      use:modalFocus
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          if (confirmingDeleteKeyId) {
            e.stopPropagation();
            confirmingDeleteKeyId = null;
            return;
          }
          onClose();
        }
      }}
    >
      <div class="conn-header">
        <div>
          <div class="conn-title">Host &amp; Storage</div>
          <div class="conn-subtitle">
            Active:
            <strong>
              {connState.mode === "local"
                ? "Local Filesystem"
                : connState.mode === "local-saf"
                  ? "Local Folder (SAF)"
                  : connState.mode === "termux"
                    ? "Termux Host"
                    : connState.mode === "ssh"
                      ? `SSH Host${connState.sshTarget ? ` (${connState.sshTarget})` : ""}`
                      : "Remote Host"}
            </strong>
            · {connState.status}
          </div>
        </div>
        <button type="button" class="conn-close" aria-label="Close" onclick={onClose}>×</button>
      </div>

      <div class="conn-body">
        {#if feedback || connState.detail}
          {@const isError = connState.status === "error" || Boolean(feedback)}
          <div
            class="conn-alert"
            class:error={isError}
            role={isError ? "alert" : "status"}
            aria-live={isError ? "assertive" : "polite"}
          >
            {feedback ?? connState.detail}
          </div>
        {/if}

        {#if isDesktop}
          <section class="conn-card" class:active={connState.mode === "local"}>
            <div class="card-head">
              <div>
                <div class="card-title">Local Filesystem</div>
                <div class="card-desc">
                  Work on folders directly on this computer without SSH or remote tunnels.
                </div>
              </div>
              {#if connState.mode === "local"}
                <span class="badge ok">Active</span>
              {/if}
            </div>
            <div class="card-actions">
              {#if connState.mode !== "local" && connection.useLocal}
                <button
                  type="button"
                  class="btn"
                  disabled={busy}
                  onclick={() => void switchToLocalDesktop()}
                >
                  Use Local Filesystem
                </button>
              {/if}
              <button
                type="button"
                class="btn primary"
                disabled={busy}
                onclick={() =>
                  void (async () => {
                    if (connState.mode !== "local" && connection.useLocal) {
                      await connection.useLocal();
                    }
                    onClose();
                    onPickSafFolder();
                  })()}
              >
                Open Local Folder…
              </button>
            </div>
          </section>
        {:else}
          <section class="conn-card" class:active={connState.mode === "local-saf"}>
            <div class="card-head">
              <div>
                <div class="card-title">Local Storage (SAF)</div>
                <div class="card-desc">Edit any Android folder offline without Termux or SSH.</div>
              </div>
              {#if connState.mode === "local-saf"}
                <span class="badge ok">Active</span>
              {/if}
            </div>
            <div class="card-actions">
              {#if connState.mode !== "local-saf" && connection.useLocalSaf}
                <button
                  type="button"
                  class="btn"
                  disabled={busy}
                  onclick={() => void switchToLocalSaf()}
                >
                  Use Local Storage
                </button>
              {/if}
              <button
                type="button"
                class="btn primary"
                disabled={busy}
                onclick={() =>
                  void (async () => {
                    if (connState.mode !== "local-saf" && connection.useLocalSaf) {
                      await connection.useLocalSaf();
                    }
                    onClose();
                    onPickSafFolder();
                  })()}
              >
                Pick Android Folder…
              </button>
            </div>
          </section>
        {/if}

        {#if sshSupported}
          <section class="conn-card" class:active={connState.mode === "ssh"}>
            <div class="card-head">
              <div>
                <div class="card-title">SSH Host (Built-in Client)</div>
                <div class="card-desc">
                  Connect directly to Windows, macOS, or Linux running Inkshine Desktop or
                  <code>inkshine-host</code>{isDesktop ? "." : " — zero Termux required."}
                </div>
              </div>
              <span
                class="badge"
                class:ok={connState.mode === "ssh" && connState.status === "connected"}
              >
                {connState.mode === "ssh" && connState.status === "connected" ? "Connected" : "SSH"}
              </span>
            </div>

            {#if sshProfiles.length > 0}
              <div class="ssh-profiles" role="list" aria-label="Saved SSH hosts">
                {#each sshProfiles as profile (profile.id)}
                  {@const displayWorkspace = profile.lastWorkspace || profile.workspace}
                  <div class="ssh-profile-row" role="listitem">
                    <button
                      type="button"
                      class="ssh-profile-select"
                      disabled={busy}
                      onclick={() => loadProfileIntoForm(profile)}
                    >
                      <span class="ssh-profile-name">{profile.name}</span>
                      <span class="ssh-profile-meta">
                        {profile.username ? `${profile.username}@` : ""}{profile.host}:{profile.port}{displayWorkspace ? ` · ${displayWorkspace}` : ""}
                      </span>
                    </button>
                    <button
                      type="button"
                      class="btn mini primary"
                      disabled={busy}
                      onclick={() => void connectSshHost(undefined, profile)}
                    >
                      Connect
                    </button>
                    <button
                      type="button"
                      class="btn mini"
                      aria-label={`Delete ${profile.name}`}
                      disabled={busy}
                      onclick={() => void deleteSavedSshProfile(profile.id)}
                    >
                      ×
                    </button>
                  </div>
                {/each}
              </div>
            {/if}

            <div class="remote-fields">
              <input
                type="text"
                bind:value={sshHost}
                placeholder="Host or user@host[:port] (e.g. alice@mybox.local)"
                aria-label="SSH host"
              />
              <div class="field-row">
                <input
                  type="text"
                  bind:value={sshUsername}
                  placeholder="Username (if not in host)"
                  aria-label="SSH username"
                />
                <input
                  type="number"
                  min="1"
                  max="65535"
                  bind:value={sshPort}
                  placeholder="Port"
                  class="port-input"
                  aria-label="SSH port"
                />
              </div>
              <input
                type="text"
                bind:value={sshWorkspace}
                placeholder={editingSshProfile?.lastWorkspace && !sshWorkspace.trim()
                  ? `Last folder: ${editingSshProfile.lastWorkspace} (leave blank to reuse)`
                  : "Remote workspace folder (optional — leave blank to pick from allowed folders)"}
                aria-label="Remote workspace path"
              />

              <div class="field-row">
                <select
                  bind:value={sshKeyId}
                  aria-label="SSH private key"
                  class="key-select"
                  onchange={() => {
                    confirmingDeleteKeyId = null;
                    sshPassphrase = "";
                    sshPassphraseNeeded = false;
                    copiedPublicKey = false;
                    copiedAuthorizedKeys = false;
                    if (!sshKeyId) {
                      showAuthorizedKeys = false;
                    }
                  }}
                >
                  <option value="">
                    {isDesktop
                      ? "System SSH Agent / ~/.ssh defaults (or password)"
                      : unlockedKeyCount > 0
                        ? `Unlocked SSH Agent keys (${unlockedKeyCount} unlocked) / password`
                        : "No private key (password auth)"}
                  </option>
                  {#each sshKeys as key (key.id)}
                    <option value={key.id}>
                      {key.name} ({key.keyType}){key.encrypted ? (key.unlocked ? " 🔓" : key.biometricEnabled ? " 🔐" : " 🔒") : ""}
                    </option>
                  {/each}
                </select>
                {#if sshKeyId && connection.deleteSshKey}
                  <button
                    type="button"
                    class="btn"
                    title="Delete selected SSH key"
                    aria-label="Delete selected SSH key"
                    aria-expanded={confirmingDeleteKeyId === sshKeyId}
                    disabled={busy}
                    onclick={() => {
                      confirmingDeleteKeyId = sshKeyId;
                    }}
                  >
                    ×
                  </button>
                {/if}
              </div>

              {#if confirmingDeleteKeyId && selectedSshKey && selectedSshKey.id === confirmingDeleteKeyId}
                {@const isGenerated = selectedSshKey.origin === "generated"}
                {@const isImported = selectedSshKey.origin === "imported"}
                {@const isPermanentDestruction = isGenerated || (!isImported && !isDesktop)}
                <div
                  class="agent-panel danger-panel"
                  role="alertdialog"
                  aria-label="Confirm SSH key removal"
                >
                  <div class="agent-title danger-title">
                    {isPermanentDestruction ? "Delete SSH Key Permanently?" : "Remove SSH Key?"}
                  </div>
                  <div class="danger-meta">
                    <strong>{selectedSshKey.name}</strong>
                    <code>({selectedSshKey.keyType})</code>
                    {#if selectedSshKey.fingerprint}
                      <div class="danger-fingerprint">
                        Fingerprint: <code>{selectedSshKey.fingerprint}</code>
                      </div>
                    {/if}
                  </div>
                  {#if affectedSshProfiles.length > 0}
                    <div class="danger-profiles">
                      Used by {affectedSshProfiles.length} saved
                      {affectedSshProfiles.length === 1 ? "profile" : "profiles"}
                      ({affectedSshProfiles.map((p) => p.name).join(", ")}) —
                      {affectedSshProfiles.length === 1 ? "it" : "they"} will be unlinked from this
                      key.
                    </div>
                  {/if}
                  <div class="agent-note">
                    {#if isGenerated}
                      This key was generated inside Inkshine and its private key is stored nowhere
                      else. Deleting it permanently destroys the private key — it cannot be
                      recovered or re-imported, and you will need to generate a new key and update
                      <code>~/.ssh/authorized_keys</code> on your remote host(s).
                    {:else if isImported && !isDesktop}
                      This removes Inkshine's encrypted copy and unlinks any saved profiles using
                      it. Your original external key file is untouched and can be re-imported later.
                    {:else if isImported && isDesktop}
                      This removes the key reference from Inkshine and unlinks any saved profiles
                      using it. Your original key file on disk is untouched and can be re-imported
                      later.
                    {:else}
                      Inkshine's stored copy of this key will be permanently removed. Keys generated
                      inside Inkshine cannot be recovered or re-imported (external imported key
                      files remain untouched on disk).
                    {/if}
                  </div>
                  <div class="card-actions">
                    <button
                      type="button"
                      class="btn mini danger"
                      disabled={busy}
                      onclick={() => void deleteSelectedSshKey()}
                    >
                      {isPermanentDestruction ? "Delete Key Permanently" : "Remove Key"}
                    </button>
                    <button
                      type="button"
                      class="btn mini"
                      disabled={busy}
                      onclick={() => (confirmingDeleteKeyId = null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              {/if}

              {#if connection.importSshKey || connection.generateSshKey || selectedSshKey?.authorizedKeysEntry || selectedSshKey?.publicKey}
                <div class="card-actions">
                  {#if connection.importSshKey}
                    <button
                      type="button"
                      class="btn mini"
                      disabled={busy}
                      onclick={() => void importSshPrivateKey()}
                    >
                      Import Key…
                    </button>
                  {/if}
                  {#if connection.generateSshKey}
                    <button
                      type="button"
                      class="btn mini"
                      disabled={busy}
                      onclick={() => {
                        showGenerateSshKey = !showGenerateSshKey;
                        if (showGenerateSshKey) {
                          genKeyEnableBiometric = Boolean(sshAgentStatus?.biometricAvailable);
                        } else {
                          genKeyPassphrase = "";
                        }
                      }}
                    >
                      Generate Key…
                    </button>
                  {/if}
                  {#if selectedSshKey?.authorizedKeysEntry}
                    <button
                      type="button"
                      class="btn mini primary"
                      disabled={busy}
                      onclick={() => void copySelectedAuthorizedKeysEntry()}
                    >
                      {copiedAuthorizedKeys ? "Copied!" : "Copy authorized_keys Entry"}
                    </button>
                    <button
                      type="button"
                      class="btn mini"
                      disabled={busy}
                      onclick={() => (showAuthorizedKeys = !showAuthorizedKeys)}
                    >
                      {showAuthorizedKeys ? "Hide authorized_keys" : "View authorized_keys"}
                    </button>
                  {/if}
                  {#if selectedSshKey?.publicKey}
                    <button
                      type="button"
                      class="btn mini"
                      disabled={busy}
                      onclick={() => void copySelectedPublicKey()}
                    >
                      {copiedPublicKey ? "Copied!" : "Copy Raw Public Key"}
                    </button>
                  {/if}
                </div>
              {/if}

              {#if showAuthorizedKeys && selectedSshKey?.authorizedKeysEntry}
                <div class="agent-panel" role="group" aria-label="Restricted authorized_keys entry">
                  <div class="agent-title">Restricted authorized_keys Entry</div>
                  <div class="agent-note">
                    Add this line to <code>~/.ssh/authorized_keys</code> on your host. This key is
                    locked to running <code>inkshine-host</code> with loopback forwarding
                    (<code>127.0.0.1</code>) only.
                  </div>
                  <textarea
                    class="authorized-keys-textarea"
                    readonly
                    rows={4}
                    aria-label="Restricted authorized_keys entry"
                    value={selectedSshKey.authorizedKeysEntry}
                    onclick={(e) => e.currentTarget.select()}
                  ></textarea>
                  <div class="card-actions">
                    <button
                      type="button"
                      class="btn mini primary"
                      disabled={busy}
                      onclick={() => void copySelectedAuthorizedKeysEntry()}
                    >
                      {copiedAuthorizedKeys ? "Copied!" : "Copy authorized_keys Entry"}
                    </button>
                    {#if selectedSshKey.publicKey}
                      <button
                        type="button"
                        class="btn mini"
                        disabled={busy}
                        onclick={() => void copySelectedPublicKey()}
                      >
                        {copiedPublicKey ? "Copied!" : "Copy Raw Public Key"}
                      </button>
                    {/if}
                  </div>
                </div>
              {/if}

              {#if showGenerateSshKey && connection.generateSshKey}
                <div class="agent-panel" role="group" aria-label="Generate Ed25519 SSH key">
                  <div class="agent-title">Generate Ed25519 SSH Key</div>
                  <input
                    type="text"
                    bind:value={genKeyName}
                    placeholder="Key name (e.g. inkshine-android)"
                    aria-label="New SSH key name"
                  />
                  <input
                    type="password"
                    bind:value={genKeyPassphrase}
                    placeholder={sshAgentStatus?.biometricAvailable && genKeyEnableBiometric
                      ? "Optional passphrase fallback (never saved)"
                      : "Passphrase (optional, never saved)"}
                    aria-label="New SSH key passphrase"
                  />
                  {#if sshAgentStatus?.biometricAvailable}
                    <label class="inline-check">
                      <input type="checkbox" bind:checked={genKeyEnableBiometric} />
                      <span>Unlock with Biometric / Device Lock</span>
                    </label>
                    {#if genKeyEnableBiometric && !genKeyPassphrase}
                      <div class="agent-note">
                        Biometric-only keys are stored exclusively under Android Keystore biometric/device lock — no unencrypted copy is saved.
                      </div>
                    {/if}
                  {/if}
                  <div class="card-actions">
                    <button
                      type="button"
                      class="btn mini primary"
                      disabled={busy}
                      onclick={() => void generateNewSshKey()}
                    >
                      Create Ed25519 Key
                    </button>
                    <button
                      type="button"
                      class="btn mini"
                      disabled={busy}
                      onclick={() => {
                        showGenerateSshKey = false;
                        genKeyPassphrase = "";
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              {/if}

              {#if (selectedSshKey?.encrypted && !selectedSshKeyUnlocked && !selectedSshKey.biometricEnabled) || sshPassphraseNeeded}
                <input
                  type="password"
                  bind:value={sshPassphrase}
                  placeholder="Key passphrase (never saved)"
                  aria-label="SSH key passphrase"
                />
              {/if}

              {#if sshAgentSupported}
                <div class="agent-panel" role="group" aria-label="SSH Key Agent">
                  <div class="agent-head">
                    <span class="agent-title">SSH Key Agent</span>
                    <span class="badge" class:ok={unlockedKeyCount > 0}>
                      {unlockedKeyCount === 0
                        ? "No keys unlocked"
                        : `${unlockedKeyCount} ${unlockedKeyCount === 1 ? "key" : "keys"} unlocked in RAM`}
                    </span>
                  </div>
                  <div class="agent-controls">
                    {#if selectedSshKey && selectedSshKeyUnlocked && connection.lockSshKey}
                      <button
                        type="button"
                        class="btn mini"
                        disabled={busy}
                        onclick={() => void lockSelectedSshKey()}
                      >
                        Lock
                      </button>
                    {:else if selectedSshKey && !selectedSshKeyUnlocked && connection.unlockSshKey}
                      <button
                        type="button"
                        class="btn mini primary"
                        disabled={busy}
                        onclick={() => void unlockSelectedSshKey()}
                      >
                        {selectedSshKey.biometricEnabled ? "Unlock (Biometric)" : "Unlock"}
                      </button>
                    {/if}
                    {#if sshAgentStatus?.biometricAvailable && selectedSshKey?.encrypted}
                      {#if selectedSshKey.biometricEnabled && connection.disableSshKeyBiometric}
                        <button
                          type="button"
                          class="btn mini"
                          disabled={busy}
                          onclick={() => void disableBiometricForSelectedKey()}
                        >
                          Disable Biometric
                        </button>
                      {:else if !selectedSshKey.biometricEnabled && connection.enableSshKeyBiometric}
                        <button
                          type="button"
                          class="btn mini"
                          disabled={busy}
                          onclick={() => void enableBiometricForSelectedKey()}
                        >
                          Enable Biometric
                        </button>
                      {/if}
                    {/if}
                    {#if unlockedKeyCount > 0 && connection.lockAllSshKeys}
                      <button
                        type="button"
                        class="btn mini"
                        disabled={busy}
                        onclick={() => void lockAllUnlockedSshKeys()}
                      >
                        Lock All Keys
                      </button>
                    {/if}
                    <label class="agent-ttl-label">
                      <span>Auto-lock</span>
                      <select
                        class="agent-ttl-select"
                        aria-label="SSH key agent auto-lock timeout"
                        value={String(sshAgentStatus?.ttlMinutes ?? 15)}
                        disabled={busy || !connection.setSshAgentConfig}
                        onchange={(e) => {
                          const parsed = Number(e.currentTarget.value);
                          if (Number.isInteger(parsed)) {
                            void updateSshAgentConfig({ ttlMinutes: parsed });
                          }
                        }}
                      >
                        <option value="5">5 min</option>
                        <option value="15">15 min</option>
                        <option value="60">1 hour</option>
                        <option value="0">Until app closes</option>
                        {#if sshAgentStatus && !sshAgentTtlPresets.includes(sshAgentStatus.ttlMinutes as (typeof sshAgentTtlPresets)[number])}
                          <option value={String(sshAgentStatus.ttlMinutes)}>
                            {sshAgentStatus.ttlMinutes} min
                          </option>
                        {/if}
                      </select>
                    </label>
                  </div>
                  <label class="inline-check">
                    <input
                      type="checkbox"
                      checked={sshAgentStatus?.lockOnScreenOff ?? false}
                      disabled={busy || !connection.setSshAgentConfig}
                      onchange={(e) =>
                        void updateSshAgentConfig({ lockOnScreenOff: e.currentTarget.checked })}
                    />
                    <span>Lock keys when screen turns off</span>
                  </label>
                  <div class="agent-note">
                    Passphrases are never saved to disk — unlocked keys live in RAM only.
                  </div>
                </div>
              {/if}

              {#if !sshKeyId || sshShowAdvanced}
                <input
                  type="password"
                  bind:value={sshPassword}
                  placeholder="SSH password (optional, never saved)"
                  aria-label="SSH password"
                />
              {/if}

              {#if sshShowAdvanced}
                <div class="field-row">
                  <input
                    type="text"
                    bind:value={sshProxyJump}
                    placeholder="ProxyJump (e.g. user@bastion:22)"
                    aria-label="SSH ProxyJump"
                  />
                  <select bind:value={sshRemotePlatform} aria-label="Remote host OS" class="os-select">
                    <option value="auto">Auto OS</option>
                    <option value="posix">macOS / Linux</option>
                    <option value="windows">Windows</option>
                  </select>
                </div>
                <input
                  type="text"
                  bind:value={sshName}
                  placeholder="Profile label (optional)"
                  aria-label="SSH profile label"
                />
                <label class="inline-check">
                  <input type="checkbox" bind:checked={sshSaveOnConnect} />
                  <span>Save host profile after connecting</span>
                </label>
              {/if}
            </div>

            {#if sshChallenge}
              <div class="ssh-challenge" class:danger={sshChallenge.mismatch} role="alert">
                <div class="ssh-challenge-title">
                  {sshChallenge.mismatch
                    ? "Host Key Changed — Possible Security Risk"
                    : "Verify SSH Host Key (Trust On First Use)"}
                </div>
                <div class="ssh-challenge-meta">
                  Host: <code>{sshChallenge.host}:{sshChallenge.port}</code> ·
                  <code>{sshChallenge.keyType}</code>
                </div>
                <div class="ssh-fingerprint">Received: <code>{sshChallenge.fingerprint}</code></div>
                {#if sshChallenge.expectedFingerprint}
                  <div class="ssh-fingerprint">
                    Expected: <code>{sshChallenge.expectedFingerprint}</code>
                  </div>
                {/if}
                <div class="card-actions">
                  {#if !sshChallenge.mismatch}
                    <button
                      type="button"
                      class="btn primary"
                      disabled={busy}
                      onclick={() => void connectSshHost(sshChallenge?.fingerprint)}
                    >
                      Trust &amp; Connect
                    </button>
                  {:else}
                    <button
                      type="button"
                      class="btn"
                      disabled={busy}
                      onclick={() => void forgetKnownHostAndRetryReset()}
                    >
                      Forget Known Host
                    </button>
                  {/if}
                  <button type="button" class="btn" disabled={busy} onclick={() => (sshChallenge = null)}>
                    Cancel
                  </button>
                </div>
              </div>
            {/if}

            {#if sshRemoteDisabled}
              <div class="setup-box">
                <div class="ssh-challenge-title">Remote Host Opt-In Required on Server</div>
                <ol class="setup-list">
                  <li>
                    <strong>Inkshine Desktop (Windows / macOS / Linux):</strong> Open Command Palette
                    (<code>Ctrl+Shift+P</code>) and run
                    <strong>Remote Host: Enable SSH Access</strong>.
                  </li>
                  <li>
                    <strong>Headless Linux Server:</strong> Run
                    <code>inkshine-host --enable-remote --allow-root &lt;folder&gt;</code> once over SSH.
                  </li>
                </ol>
                <div class="card-actions">
                  <button
                    type="button"
                    class="btn primary"
                    disabled={busy}
                    onclick={() => void connectSshHost()}
                  >
                    Retry Connect
                  </button>
                </div>
              </div>
            {/if}

            <div class="card-actions">
              <button
                type="button"
                class="btn primary"
                disabled={busy}
                onclick={() => void connectSshHost()}
              >
                {busy && connState.mode === "ssh"
                  ? "Connecting…"
                  : connState.mode === "ssh" && connState.status === "connected"
                    ? "Reconnect SSH"
                    : "Connect SSH"}
              </button>
              {#if connState.mode === "ssh" && connState.status === "connected" && connection.disconnectSsh}
                <button
                  type="button"
                  class="btn"
                  disabled={busy}
                  onclick={() => void disconnectSshSession()}
                >
                  Disconnect
                </button>
              {/if}
              {#if connection.importSshConfig}
                <button
                  type="button"
                  class="btn"
                  disabled={busy}
                  onclick={() => void importSshConfigFile()}
                >
                  Import ~/.ssh/config…
                </button>
              {/if}
              {#if sshHost.trim()}
                <button
                  type="button"
                  class="btn"
                  disabled={busy}
                  onclick={() => void saveCurrentSshProfile()}
                >
                  Save Profile
                </button>
              {/if}
              <button type="button" class="btn" onclick={() => (sshShowAdvanced = !sshShowAdvanced)}>
                {sshShowAdvanced ? "Fewer Options" : "Advanced"}
              </button>
            </div>
          </section>
        {/if}

        {#if connection.connectTermux}
          <section class="conn-card" class:active={connState.mode === "termux"}>
          <div class="card-head">
            <div>
              <div class="card-title">Termux Host (Local Git &amp; Ripgrep)</div>
              <div class="card-desc">
                On-device git diffs, ripgrep search, live watcher, and shared AI review files.
              </div>
            </div>
            <span class="badge" class:ok={connState.mode === "termux" && connState.status === "connected"}>
              {#if connState.termuxInstalled === false}
                Not Installed
              {:else if connState.mode === "termux" && connState.status === "connected"}
                Connected
              {:else}
                Ready
              {/if}
            </span>
          </div>

          <div class="card-actions">
            {#if connState.termuxInstalled !== false && connState.termuxPermissionGranted === false && connection.requestTermuxPermission}
              <button
                type="button"
                class="btn"
                disabled={busy}
                onclick={() => void connection.requestTermuxPermission?.()}
              >
                Grant RUN_COMMAND Permission
              </button>
            {/if}
            <button
              type="button"
              class="btn primary"
              disabled={busy || connState.termuxInstalled === false}
              onclick={() => void connectTermux()}
            >
              {busy && connState.mode === "termux" ? "Connecting…" : "Connect & Auto-Start"}
            </button>
            <button type="button" class="btn" onclick={() => (showSetup = !showSetup)}>
              {showSetup ? "Hide Setup" : "1-Time Setup"}
            </button>
          </div>

          {#if showSetup}
            <div class="setup-box">
              <ol class="setup-list">
                <li>Install <strong>Termux</strong> from <strong>F-Droid or GitHub</strong> (not Google Play).</li>
                <li>
                  In Android Settings → Apps → Termux: enable <strong>Appear on top</strong> and
                  set <strong>Battery → Unrestricted</strong>.
                </li>
                <li>
                  Run this 1-time command in Termux (upgrades packages, installs
                  <code>nodejs</code>/<code>git</code>/<code>ripgrep</code>, enables
                  <code>allow-external-apps=true</code>, downloads <code>inkshine-host.cjs</code>,
                  and sets up shared storage):
                </li>
              </ol>
              <pre class="setup-cmd">{setupCommand || "Loading setup command…"}</pre>
              <ol class="setup-list" start={4}>
                <li>
                  Approve the storage prompt (if shown), restart Termux (<code>exit</code> and
                  reopen), then tap <strong>Connect &amp; Auto-Start</strong>.
                </li>
              </ol>
              <div class="card-actions">
                <button type="button" class="btn" onclick={() => void copySetupCommand()}>
                  {copiedSetup ? "Copied!" : "Copy Command"}
                </button>
                {#if connection.openTermuxApp}
                  <button
                    type="button"
                    class="btn"
                    onclick={() => void connection.openTermuxApp?.()}
                  >
                    Open Termux
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        </section>
        {/if}

        {#if hostConnected && workspace.listSubdirectories}
          <section class="conn-card active">
            <div class="card-head">
              <div>
                <div class="card-title">Browse Host Folders</div>
                <div class="card-desc mono">
                  {browsePath || (browseEntries.length > 0 ? "Allowed Folders" : "~")}
                </div>
              </div>
            </div>
            <div class="card-actions">
              <button
                type="button"
                class="btn"
                disabled={browseBusy || browseParent === null}
                onclick={() => browseParent !== null && void loadDirectories(browseParent)}
              >
                ↑ Up
              </button>
              <button
                type="button"
                class="btn"
                disabled={browseBusy}
                onclick={() => void loadDirectories(browsePath)}
              >
                ↻ Refresh
              </button>
              <button
                type="button"
                class="btn primary"
                disabled={!browsePath}
                onclick={() => {
                  if (browsePath) {
                    onOpenWorkspace(browsePath);
                    onClose();
                  }
                }}
              >
                Open This Folder
              </button>
            </div>
            {#if browseError}
              <div class="browse-error">{browseError}</div>
            {:else if browseBusy}
              <div class="browse-empty">Loading folders…</div>
            {:else if browseEntries.length === 0}
              <div class="browse-empty">
                {browsePath
                  ? "No subfolders here."
                  : "No allowed folders are configured on this host yet. Add an allowed folder in the host's Host & Storage settings or run inkshine-host --allow-root <folder>."}
              </div>
            {:else}
              <div class="folder-list" role="list">
                {#each browseEntries as entry (entry.path)}
                  <button
                    type="button"
                    class="folder-row"
                    onclick={() => void loadDirectories(entry.path)}
                  >
                    <span class="folder-icon">▸</span>
                    <span class="folder-name">{entry.name}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </section>
        {/if}

        <section class="conn-card" class:active={connState.mode === "remote"}>
          <div class="card-head">
            <div>
              <div class="card-title">Remote Host (Tailscale / Manual Tunnel)</div>
              <div class="card-desc">
                Connect to <code>inkshine-host</code> over HTTPS (e.g. Tailscale Serve) or an
                external SSH tunnel (<code>http://127.0.0.1:&lt;port&gt;</code>).
              </div>
            </div>
            {#if connState.mode === "remote" && connState.status === "connected"}
              <span class="badge ok">Connected</span>
            {/if}
          </div>
          <div class="remote-fields">
            <input
              type="url"
              bind:value={remoteUrl}
              placeholder="https://my-box.tailnet.ts.net"
              aria-label="Remote host URL"
            />
            <input
              type="password"
              bind:value={remoteToken}
              placeholder="Bearer token"
              aria-label="Remote host bearer token"
            />
          </div>
          <div class="card-actions">
            <button type="button" class="btn" disabled={busy} onclick={() => void connectRemoteHost()}>
              Connect Remote
            </button>
            <button
              type="button"
              class="btn"
              onclick={() => (showExternalSshHelper = !showExternalSshHelper)}
            >
              {showExternalSshHelper ? "Hide SSH Helper" : "External SSH Helper"}
            </button>
          </div>

          {#if showExternalSshHelper}
            <div class="setup-box">
              <div class="card-desc">
                Prefer ConnectBot, Termius, or JuiceSSH? Forward port 48731 via your external SSH
                app, then enter <code>http://127.0.0.1:48732</code> and the host token above:
              </div>
              <pre class="setup-cmd">{EXTERNAL_SSH_HELPER_CMD}
{REMOTE_HOST_START_CMD}</pre>
              <div class="card-actions">
                <button type="button" class="btn" onclick={() => void copyExternalSshCommand()}>
                  {copiedExternalSsh ? "Copied!" : "Copy SSH Commands"}
                </button>
              </div>
            </div>
          {/if}
        </section>

        {#if isDesktop && settings && onUpdateSettings}
          <section class="conn-card" class:active={settings.remoteHostEnabled}>
            <div class="card-head">
              <div>
                <div class="card-title">This Machine as Remote Host (Server Settings)</div>
                <div class="card-desc">
                  Allow other Inkshine clients (Android, Windows, macOS, Linux) to connect to this
                  machine over SSH and choose which folders they may access.
                </div>
              </div>
              <span class="badge" class:ok={settings.remoteHostEnabled}>
                {settings.remoteHostEnabled ? "Enabled" : "Disabled"}
              </span>
            </div>

            <div class="card-actions">
              <button
                type="button"
                class="btn"
                class:primary={!settings.remoteHostEnabled}
                disabled={busy}
                onclick={() =>
                  void onUpdateSettings({ remoteHostEnabled: !settings.remoteHostEnabled })}
              >
                {settings.remoteHostEnabled ? "Disable Remote SSH Access" : "Enable Remote SSH Access"}
              </button>
              {#if onPickAllowedFolder}
                <button
                  type="button"
                  class="btn"
                  disabled={busy}
                  onclick={() => void addAllowedFolder()}
                >
                  + Add Allowed Folder…
                </button>
              {/if}
            </div>

            {#if shimPath}
              <div class="card-desc">
                Managed SSH host command shim: <code>{shimPath}</code>
              </div>
            {/if}

            <div class="allowed-roots-block">
              <div class="allowed-roots-label">Allowed Remote Folders</div>
              {#if (settings.remoteAllowedRoots ?? []).length === 0}
                <div class="browse-empty">
                  {settings.remoteAllowAnyFolder
                    ? "No folder restrictions — remote clients can access any readable folder."
                    : "No folders allowed yet — remote SSH clients cannot open workspaces until you add an allowed folder or enable unrestricted access below."}
                </div>
              {:else}
                <div class="ssh-profiles" role="list" aria-label="Allowed remote folders">
                  {#each settings.remoteAllowedRoots ?? [] as allowedRoot (allowedRoot)}
                    <div class="ssh-profile-row" role="listitem">
                      <span class="allowed-root-path">{allowedRoot}</span>
                      <button
                        type="button"
                        class="btn mini"
                        aria-label={`Remove allowed folder ${allowedRoot}`}
                        disabled={busy}
                        onclick={() => void removeAllowedFolder(allowedRoot)}
                      >
                        ×
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}
              <label class="inline-check">
                <input
                  type="checkbox"
                  checked={settings.remoteAllowAnyFolder}
                  onchange={(e) =>
                    void onUpdateSettings({ remoteAllowAnyFolder: e.currentTarget.checked })}
                />
                <span>Allow any folder on this machine (unrestricted)</span>
              </label>
            </div>
          </section>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .conn-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.52);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: max(16px, var(--ink-safe-top, 16px)) 12px max(16px, var(--ink-safe-bottom, 16px));
    z-index: 110;
  }
  .conn-box {
    width: min(640px, 100%);
    max-height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    border-radius: 12px;
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.48);
    overflow: hidden;
    outline: none;
  }
  .conn-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border-bottom: 1px solid var(--ink-border);
    background: var(--ink-bg);
  }
  .conn-title {
    font-size: 15px;
    font-weight: 700;
    color: var(--ink-fg);
  }
  .conn-subtitle {
    font-size: 12px;
    color: var(--ink-muted-fg);
    margin-top: 2px;
  }
  .conn-close {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    width: 34px;
    height: 34px;
    font-size: 20px;
    border-radius: 6px;
    cursor: pointer;
  }
  .conn-body {
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .conn-alert {
    padding: 8px 10px;
    border-radius: 7px;
    font-size: 12.5px;
    background: color-mix(in srgb, var(--ink-accent) 14%, transparent);
    border: 1px solid var(--ink-accent);
    color: var(--ink-fg);
    overflow-wrap: anywhere;
  }
  .conn-alert.error {
    background: color-mix(in srgb, var(--ink-red) 14%, transparent);
    border-color: var(--ink-red);
  }
  .conn-card {
    background: var(--ink-bg);
    border: 1px solid var(--ink-border);
    border-radius: 9px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .conn-card.active {
    border-color: var(--ink-accent);
  }
  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .card-title {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ink-fg);
  }
  .card-desc {
    font-size: 12px;
    color: var(--ink-muted-fg);
    margin-top: 2px;
    overflow-wrap: anywhere;
  }
  .card-desc.mono {
    font-family: ui-monospace, monospace;
    color: var(--ink-accent);
  }
  .badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 99px;
    border: 1px solid var(--ink-border);
    color: var(--ink-muted-fg);
    flex-shrink: 0;
  }
  .badge.ok {
    border-color: var(--ink-green);
    color: var(--ink-green);
    background: color-mix(in srgb, var(--ink-green) 14%, transparent);
  }
  .card-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 6px;
    padding: 7px 11px;
    font-size: 12.5px;
    min-height: 36px;
    cursor: pointer;
  }
  .btn.mini {
    min-height: 30px;
    padding: 4px 9px;
    font-size: 12px;
  }
  .btn.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 20%, transparent);
    font-weight: 600;
  }
  .btn.danger {
    border-color: var(--ink-red);
    background: color-mix(in srgb, var(--ink-red) 20%, transparent);
    color: var(--ink-fg);
    font-weight: 600;
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .ssh-profiles {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ssh-profile-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 6px;
    border: 1px solid var(--ink-border);
    background: var(--ink-surface);
  }
  .ssh-profile-select {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--ink-fg);
    text-align: left;
    display: flex;
    flex-direction: column;
    padding: 2px 4px;
    cursor: pointer;
  }
  .ssh-profile-name {
    font-size: 12.5px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ssh-profile-meta {
    font-size: 11px;
    color: var(--ink-muted-fg);
    font-family: ui-monospace, monospace;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ssh-challenge {
    border: 1px solid var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 10%, transparent);
    border-radius: 7px;
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ssh-challenge.danger {
    border-color: var(--ink-red);
    background: color-mix(in srgb, var(--ink-red) 12%, transparent);
  }
  .ssh-challenge-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-fg);
  }
  .ssh-challenge-meta,
  .ssh-fingerprint {
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    overflow-wrap: anywhere;
  }
  .ssh-fingerprint code {
    color: var(--ink-fg);
    font-family: ui-monospace, monospace;
  }
  .setup-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 4px;
    border-top: 1px solid var(--ink-border);
  }
  .setup-list {
    margin: 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
    color: var(--ink-muted-fg);
    line-height: 1.45;
  }
  .setup-cmd {
    margin: 0;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--ink-border);
    background: var(--ink-surface);
    color: var(--ink-fg);
    font-family: ui-monospace, monospace;
    font-size: 11.5px;
    white-space: pre-wrap;
    word-break: break-all;
    user-select: all;
  }
  .folder-list {
    max-height: 210px;
    overflow-y: auto;
    border: 1px solid var(--ink-border);
    border-radius: 7px;
    background: var(--ink-surface);
  }
  .folder-row {
    width: 100%;
    min-height: 40px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border: none;
    border-bottom: 1px solid color-mix(in srgb, var(--ink-border) 50%, transparent);
    background: transparent;
    color: var(--ink-fg);
    text-align: left;
    font-size: 13px;
    cursor: pointer;
  }
  .folder-row:last-child {
    border-bottom: none;
  }
  .folder-row:hover {
    background: var(--ink-surface-elevated);
  }
  .folder-icon {
    color: var(--ink-accent);
  }
  .folder-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .browse-empty,
  .browse-error {
    font-size: 12px;
    color: var(--ink-muted-fg);
    padding: 6px 2px;
  }
  .browse-error {
    color: var(--ink-red);
  }
  .remote-fields {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .field-row {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .field-row input:first-child,
  .key-select {
    flex: 1;
    min-width: 0;
  }
  .port-input {
    width: 82px;
    flex: 0 0 82px;
  }
  .os-select {
    flex: 0 0 132px;
  }
  .remote-fields input,
  .remote-fields select {
    width: 100%;
    min-height: 38px;
    padding: 6px 10px;
    border-radius: 6px;
    border: 1px solid var(--ink-border);
    background: var(--ink-surface);
    color: var(--ink-fg);
    font-size: 13px;
    outline: none;
  }
  .remote-fields input:focus,
  .remote-fields select:focus {
    border-color: var(--ink-accent);
  }
  .inline-check {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    color: var(--ink-muted-fg);
    cursor: pointer;
  }
  .inline-check input {
    width: auto;
    min-height: auto;
  }
  .allowed-roots-block {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 4px;
    border-top: 1px solid var(--ink-border);
  }
  .allowed-roots-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-fg);
  }
  .allowed-root-path {
    flex: 1;
    min-width: 0;
    font-size: 11.5px;
    font-family: ui-monospace, monospace;
    color: var(--ink-fg);
    padding: 2px 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .agent-panel {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid var(--ink-border);
    background: var(--ink-surface);
  }
  .agent-panel.danger-panel {
    border-color: var(--ink-red);
    background: color-mix(in srgb, var(--ink-red) 10%, var(--ink-bg));
  }
  .danger-title {
    color: var(--ink-red);
  }
  .danger-meta,
  .danger-profiles {
    font-size: 11.5px;
    color: var(--ink-fg);
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .danger-fingerprint {
    font-size: 11px;
    color: var(--ink-muted-fg);
    margin-top: 2px;
    overflow-wrap: anywhere;
  }
  .danger-meta code,
  .danger-fingerprint code {
    font-family: ui-monospace, monospace;
    color: var(--ink-fg);
  }
  .agent-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .agent-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-fg);
  }
  .agent-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .agent-ttl-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--ink-muted-fg);
    margin-left: auto;
  }
  .remote-fields .agent-ttl-select {
    width: auto;
    min-height: 30px;
    padding: 3px 8px;
    font-size: 12px;
  }
  .agent-note {
    font-size: 11px;
    color: var(--ink-muted-fg);
    line-height: 1.35;
  }
  .authorized-keys-textarea {
    width: 100%;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-family: ui-monospace, monospace;
    font-size: 11.5px;
    line-height: 1.4;
    resize: vertical;
    word-break: break-all;
    outline: none;
  }
  .authorized-keys-textarea:focus {
    border-color: var(--ink-accent);
  }
</style>
