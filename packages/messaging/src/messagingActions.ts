import { dispatchSKEvent } from "@sk/core/events";
import { reportError } from "@sk/core/report";

import { notify, request } from "./runtime";

/** Lists the URLs in newline-separated text, an array of URLs or anchor elements. */
function toUrls(links: string | string[] | NodeList): string[] {
  let urls: string[];
  if (Array.isArray(links)) {
    urls = links;
  } else if (links instanceof NodeList) {
    urls = Array.from(links)
      .filter((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement)
      .map((n) => n.href);
  } else {
    urls = links.trim().split("\n");
  }
  return urls.map((u) => u.trim()).filter((u) => u.length > 0);
}

/**
 * Open links in new tabs.
 *
 * @param str Newline-separated URLs, a list of URLs, or anchor elements.
 * @param simultaneousness How many tabs open at once; the rest wait for a tab to close.
 */
function tabOpenLink(str: string | string[] | NodeList, simultaneousness: number = 5): void {
  const urls = toUrls(str);

  if (urls.length > simultaneousness) {
    dispatchSKEvent("front", [
      "showDialog",
      `Do you really want to open all these ${urls.length} links?`,
      () => {
        urls.slice(0, simultaneousness).forEach((url) => {
          notify("openLink", {
            tab: {
              tabbed: true,
            },
            url: url,
          });
        });
        notify("queueURLs", {
          urls: urls.slice(simultaneousness),
        });
      },
    ]);
  } else {
    urls.forEach((url) => {
      notify("openLink", {
        tab: {
          tabbed: true,
        },
        url: url,
      });
    });
  }
}

function httpRequest<R = unknown>(
  args: Record<string, unknown>,
  onSuccess: (response: R) => void,
): void {
  args["method"] = "get";
  request<R>("request", args).then(onSuccess, reportError);
}

export { httpRequest, tabOpenLink, toUrls };
