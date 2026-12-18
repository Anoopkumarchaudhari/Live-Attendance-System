/**
 * WHICH OVERLAY IS ON TOP.
 *
 * Four things in this app put a layer over the page — Drawer, ConfirmDialog,
 * AlertDialog and PermissionDialog — and they nest in production: the phone's More
 * sheet opens the password sheet, which raises an error dialog over itself. Each of
 * them used to listen for Escape on the document independently, so one keystroke meant
 * to dismiss the error closed the error, the password sheet AND the menu behind it, and
 * took the half-typed password with them.
 *
 * Each also locked and restored `body.style.overflow` for itself. React runs cleanups
 * parent-first, so when an outer and an inner layer unmounted together (a route change
 * under an open sheet) the inner one restored "hidden" LAST and the page stayed
 * unscrollable.
 *
 * One stack fixes both: a layer answers Escape and traps Tab only while it is the top
 * entry, and the scroll lock is taken by the first layer in and released by the last
 * one out, whatever order they leave in.
 */

const stack: symbol[] = [];
let overflowBefore: string | null = null;

/** Registers an opened layer. Call once per open, from an effect; pair with `popModalLayer`. */
export function pushModalLayer(): symbol {
  const layer = Symbol("modal-layer");
  if (stack.length === 0) {
    overflowBefore = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  stack.push(layer);
  return layer;
}

/** Unregisters a layer. Safe to call for a layer already popped. */
export function popModalLayer(layer: symbol): void {
  const index = stack.indexOf(layer);
  if (index !== -1) stack.splice(index, 1);
  if (stack.length === 0 && overflowBefore !== null) {
    document.body.style.overflow = overflowBefore;
    overflowBefore = null;
  }
}

/** True while no later layer has opened over this one. */
export function isTopModalLayer(layer: symbol): boolean {
  return stack[stack.length - 1] === layer;
}

/**
 * The keydown handler every layer shares: Escape closes the TOP layer only, and Tab is
 * kept inside the top layer's panel. A layer that is not on top ignores both, which is
 * what lets the one above it answer.
 *
 * With nothing focusable inside (every button disabled while an action is in flight)
 * Tab is swallowed rather than let out: focus stays where it is instead of dropping to
 * the body behind a dialog that is still modal.
 */
export function modalKeyHandler(
  layer: symbol,
  panel: () => HTMLElement | null,
  onEscape: () => void,
  focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
): (event: KeyboardEvent) => void {
  return (event) => {
    if (!isTopModalLayer(layer)) return;
    if (event.key === "Escape") {
      onEscape();
      return;
    }
    if (event.key !== "Tab") return;
    const node = panel();
    if (!node) return;

    const focusable = node.querySelectorAll<HTMLElement>(focusableSelector);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) {
      event.preventDefault();
      return;
    }

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (!node.contains(document.activeElement)) {
      // Focus is already outside — a click on the page behind, or a disabled control
      // that dropped it. Bring it back in rather than letting Tab wander further.
      event.preventDefault();
      first.focus();
    }
  };
}
