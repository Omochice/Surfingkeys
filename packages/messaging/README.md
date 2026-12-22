# @sk/messaging

The content-script side of the messaging boundary between a page and the extension background.

## Responsibilities

It wraps the raw `chrome.runtime` messaging surface and the actions built on it, so other code reaches the background without touching the messaging API directly.

## Boundaries

It calls the raw `chrome.runtime` API: `request` passes a callback and rejects when the send fails, while `notify` passes none and does not observe whether the message was delivered.
It depends on `@sk/common` and `@sk/core`.
