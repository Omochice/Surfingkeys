/**
 * A background message handler, dispatched by `message.action`. It resolves to the response
 * payload: a returned value is sent as the synchronous response, while a returned promise is
 * awaited and its resolved value sent asynchronously (the dispatcher settles even on rejection).
 */
/* eslint-disable typescript/no-explicit-any -- heterogeneous dispatch registry: each handler narrows
   message/sender for itself and the dispatcher only checks the return's then-ableness, so the slot
   must stay callable with any handler shape (an `unknown` parameter would reject the typed handlers). */
export type MessageHandler = (
  message: any,
  sender?: any,
  sendResponse?: (result: any) => void,
) => any;
/* eslint-enable typescript/no-explicit-any */
