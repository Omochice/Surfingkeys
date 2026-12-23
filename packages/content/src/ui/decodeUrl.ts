import { Result } from "@praha/byethrow";
import { type DecodeError, decodeError } from "@sk/common/result";

/** Decode a whole URL, failing when it holds a malformed escape sequence. */
function tryDecodeURI(url: string): Result.Result<string, DecodeError> {
  return Result.try({
    try: () => decodeURI(url),
    catch: (cause) => decodeError(url, cause),
  });
}

/** Decode one URL component, failing when it holds a malformed escape sequence. */
function tryDecodeURIComponent(url: string): Result.Result<string, DecodeError> {
  return Result.try({
    try: () => decodeURIComponent(url),
    catch: (cause) => decodeError(url, cause),
  });
}

export { tryDecodeURI, tryDecodeURIComponent };
