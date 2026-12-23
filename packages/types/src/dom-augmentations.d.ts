// Programs load these augmentations through `types: ["@sk/types"]`, because code that uses the globals imports nothing that would pull them in.
// A chrome/WebExtension type declared here would leak extension globals into @sk/core.
//
// A `type` alias would not merge with the built-in interfaces, so .oxlintrc.json turns `typescript/consistent-type-definitions` off for this file.

declare global {
  interface Element {
    /** Non-standard WebKit/Blink method; absent on Firefox, hence optional. */
    scrollIntoViewIfNeeded?(centerIfNeeded?: boolean): void;
  }
  interface Event {
    sk_keyName?: string;
    sk_stopPropagation?: boolean;
    sk_suppressed?: boolean;
  }
  interface Document {
    /** Set by the Dictorium extension when its dictionary integration is active. */
    dictEnabled?: boolean;
  }
  interface Window {
    frameId?: string;
    getFrameId(): string | undefined;
    /** Non-standard text search; omitted from the lib DOM types. */
    find(
      aString: string,
      caseSensitive?: boolean,
      backwards?: boolean,
      wrapAround?: boolean,
      wholeWord?: boolean,
    ): boolean;
  }
}

export {};
