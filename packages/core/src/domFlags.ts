// Storing these flags as DOM expandos would mutate nodes the page owns.
// A plain Set would keep elements alive after the page removed them.

const autoFocusElements = new WeakSet<Element>();

/** Exempt an element from normal mode's auto-focus suppression. */
export function markAutoFocus(element: Element): void {
  autoFocusElements.add(element);
}

/** Whether the element is exempt from auto-focus suppression. */
export function isAutoFocusMarked(element: Element): boolean {
  return autoFocusElements.has(element);
}

const newlyCreatedElements = new WeakSet<Element>();

/** Flag an element as newly inserted into the page. */
export function markNewlyCreated(element: Element): void {
  newlyCreatedElements.add(element);
}

/** Whether the element is still flagged as newly inserted. */
export function isNewlyCreated(element: Element): boolean {
  return newlyCreatedElements.has(element);
}

/** Clear the newly-inserted flag. */
export function unmarkNewlyCreated(element: Element): void {
  newlyCreatedElements.delete(element);
}

const surfingKeysElements = new WeakSet<Element>();

/** Mark an element as injected by Surfingkeys rather than owned by the page. */
export function markSurfingKeysElement(element: Element): void {
  surfingKeysElements.add(element);
}

/** Whether the element was injected by Surfingkeys. */
export function isSurfingKeysElement(element: Element): boolean {
  return surfingKeysElements.has(element);
}
