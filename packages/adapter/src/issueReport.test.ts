import { describe, expect, it } from "vitest";

import { issueReportURL } from "./issueReport";

describe("issueReportURL", () => {
  it("prefills the title and a body with the description, version, browser and page", () => {
    const url = new URL(
      issueReportURL({
        title: "Broken & sad",
        description: "a=1&b=2 #3",
        pageURL: "https://example.com/?q=1&r=2#top",
      }),
    );

    expect(url.origin + url.pathname).toBe("https://github.com/Omochice/Surfingkeys/issues/new");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      title: "Broken & sad",
      body: [
        "## Error details",
        "a=1&b=2 #3",
        "SurfingKeys: 0.0.0",
        `Browser: ${navigator.userAgent}`,
        "URL: https://example.com/?q=1&r=2#top",
        "## Context",
        "**Please replace this with a description of how you were using SurfingKeys.**",
      ].join("\n\n"),
    });
  });
});
