/** The origin to name in a `postMessage` about this document, or `"*"` when it has no usable one. */
function getDocumentOrigin(): string {
  // https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage
  // Lastly, posting a message to a page at a file: URL currently requires that the targetOrigin argument be "*".
  // file:// cannot be used as a security restriction; this restriction may be modified in the future.
  // Firefox provides window.origin instead of document.origin.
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
