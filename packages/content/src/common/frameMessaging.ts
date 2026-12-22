/** The origin to name in a `postMessage` about this document, or `"*"` when it has no usable one. */
function getDocumentOrigin(): string {
  // postMessage would throw on "null" and never deliver to "file://" as a target origin.
  let origin = window.location.origin || "*";
  if (origin === "file://" || origin === "null") {
    origin = "*";
  }
  return origin;
}

/** A short random alphanumeric id, too predictable to serve as a secret. */
function generateQuickGuid(): string {
  return Math.random().toString(36).slice(2, 15) + Math.random().toString(36).slice(2, 15);
}

export { generateQuickGuid, getDocumentOrigin };
