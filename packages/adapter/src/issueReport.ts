type IssueReport = {
  title: string;
  description: string;
  pageURL: string;
};

/** The URL of a new GitHub issue prefilled with the report, the extension version and the browser. */
export function issueReportURL({ title, description, pageURL }: IssueReport): string {
  const body = `%23%23+Error+details%0A%0A${encodeURIComponent(description)}%0A%0ASurfingKeys%3A+${chrome.runtime.getManifest().version}%0A%0ABrowser%3A+${encodeURIComponent(navigator.userAgent)}%0A%0AURL%3A+${encodeURIComponent(pageURL)}%0A%0A%23%23+Context%0A%0A%2A%2APlease+replace+this+with+a+description+of+how+you+were+using+SurfingKeys.%2A%2A`;
  return `https://github.com/Omochice/Surfingkeys/issues/new?title=${encodeURIComponent(title)}&body=${body}`;
}
