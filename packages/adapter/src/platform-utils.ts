import { showPopup } from "@sk/core/utils";

import { getBrowserName } from "./browserName";
import { issueReportURL } from "./issueReport";

/** Whether the current frame is the Surfingkeys UI iframe. */
function isInUIFrame(): boolean {
  return window !== top && document.location.href.indexOf(chrome.runtime.getURL("/")) === 0;
}

function reportIssue(title: string, description: string): void {
  const url = issueReportURL({ title, description, pageURL: window.location.href });
  const error = `<h2>Uh-oh! The SurfingKeys extension encountered a bug.</h2> <p>Please click <a href="${url}" target=_blank>here</a> to start filing a new issue, append a description of how you were using SurfingKeys before this message appeared, then submit it.  Thanks for your help!</p>`;

  showPopup(error);
}

function attachFaviconToImgSrc(
  tab: { url: string; favIconUrl?: string },
  imgEl: HTMLImageElement,
): void {
  const browserName = getBrowserName();
  imgEl.src =
    browserName === "Chrome"
      ? chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(tab.url)}`)
      : (tab.favIconUrl ?? "");
}

export { attachFaviconToImgSrc, isInUIFrame, reportIssue };
