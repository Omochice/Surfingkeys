/**
 * The persisted settings bag exchanged with the background. It is deliberately distinct from the
 * engine's live conf: this is the wire/storage shape, so regex options arrive as their source
 * strings, and the index signature is honest because arbitrary user-snippet settings are merged
 * in.
 */
export type StoredSettings = {
  showAdvanced?: boolean;
  isMV3?: boolean;
  isUserScriptsAvailable?: boolean;
  localPath?: string;
  snippets?: string;
  basicMappings?: Record<string, string>;
  disabledSearchAliases?: Record<string, string>;
  findHistory?: string[];
  error?: string;
  theme?: string;
  [key: string]: unknown;
};
