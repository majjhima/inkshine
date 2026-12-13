const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") {
    return false;
  }
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isElementVisible,
  );
}

export interface ModalFocusOptions {
  readonly initialFocusSelector?: string;
}

/**
 * Traps Tab navigation inside a modal dialog while mounted, focuses an initial control,
 * and restores focus to the opener element on unmount unless focus moved elsewhere deliberately.
 */
export function modalFocus(node: HTMLElement, options?: ModalFocusOptions) {
  const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let initialSelector = options?.initialFocusSelector;
  let destroyed = false;

  queueMicrotask(() => {
    if (destroyed || !node.isConnected) return;
    if (node.contains(document.activeElement) && document.activeElement !== node) return;
    const explicit = initialSelector ? node.querySelector<HTMLElement>(initialSelector) : null;
    if (explicit && isElementVisible(explicit)) {
      explicit.focus();
      return;
    }
    const focusables = getFocusableElements(node);
    const target = focusables[0] ?? node;
    target.focus();
  });

  const handleKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const focusables = getFocusableElements(node);
    if (focusables.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === node || !node.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !node.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  node.addEventListener("keydown", handleKeydown);

  return {
    update(nextOptions?: ModalFocusOptions) {
      initialSelector = nextOptions?.initialFocusSelector;
    },
    destroy() {
      destroyed = true;
      node.removeEventListener("keydown", handleKeydown);
      const active = document.activeElement;
      const focusLeftWithClosedModal = !active || active === document.body || node.contains(active);
      if (focusLeftWithClosedModal && prevFocused && prevFocused.isConnected) {
        prevFocused.focus();
      }
    },
  };
}
