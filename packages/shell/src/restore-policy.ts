import type { HotExitState, HotExitWindow } from "@inkshine/contracts";

/**
 * Picks the window to reopen when launched with zero CLI arguments (`is` / `inkshine`):
 * the single most recent window the user did not close. Unsaved buffers of other windows
 * stay in hot-exit and come back when that folder is opened again.
 */
export function selectWindowsToRestore(state: HotExitState): readonly HotExitWindow[] {
  const mostRecent = state.windows.filter((w) => !w.closed).at(-1);
  return mostRecent ? [mostRecent] : [];
}
