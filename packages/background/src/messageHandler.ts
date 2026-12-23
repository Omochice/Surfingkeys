/**
 * A background message handler, dispatched by `message.action`. The returned value, or what the
 * returned promise resolves to, is the response payload.
 */
/* eslint-disable typescript/no-explicit-any -- heterogeneous dispatch registry: each handler narrows
   message/sender for itself, and an `unknown` parameter would reject the typed handlers. */
export type MessageHandler = (
  message: any,
  sender?: any,
  sendResponse?: (result: any) => void,
) => any;
/* eslint-enable typescript/no-explicit-any */
