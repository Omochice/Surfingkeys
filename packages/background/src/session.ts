import * as v from "valibot";

import { LOG } from "./log";

/** Reads an item of the session storage, or undefined if it is absent, malformed or unreadable. */
export async function loadSession<S extends v.GenericSchema>(
  key: string,
  schema: S,
): Promise<v.InferOutput<S> | undefined> {
  try {
    const items = await chrome.storage.session.get(key);
    const item = v.safeParse(schema, items[key]);
    return item.success ? item.output : undefined;
  } catch (error) {
    LOG("error", `Failed to read ${key} from the session storage:`, error);
    return undefined;
  }
}

/** Writes an item of the session storage; a failure is logged, never thrown. */
export async function saveSession(key: string, value: unknown): Promise<void> {
  try {
    await chrome.storage.session.set({ [key]: value });
  } catch (error) {
    LOG("error", `Failed to write ${key} to the session storage:`, error);
  }
}
