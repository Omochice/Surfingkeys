import { notify, request } from "@sk/messaging/runtime";

const disableAll = document.getElementById("disableAll")!;
const version = "Surfingkeys " + chrome.runtime.getManifest().version;

function updateStatus(blocklist: Record<string, unknown>) {
  const disabled = Object.hasOwn(blocklist, ".*");
  disableAll.textContent = (disabled ? "Enable " : "Disable ") + version;
  notify("setSurfingkeysIcon", {
    status: disabled ? "disabled" : "enabled",
  });
}

function logError(error: unknown) {
  // reportError would hide the failure: the popup has no frontend to draw its banner.
  console.error(error);
}

request<{ settings: { blocklist: Record<string, unknown> } }>("getSettings", {
  key: "blocklist",
}).then((response) => {
  updateStatus(response.settings.blocklist);
}, logError);

disableAll.addEventListener("click", () => {
  request<{ blocklist: Record<string, unknown> }>("toggleBlocklist", {
    domain: ".*",
  }).then((response) => {
    updateStatus(response.blocklist);
  }, logError);
});

document.getElementById("reportIssue")!.addEventListener("click", () => {
  window.close();
  const description = `%23%23+Error+details%0A%0A${encodeURIComponent("")}%0A%0ASurfingKeys%3A+${chrome.runtime.getManifest().version}%0A%0ABrowser%3A+${encodeURIComponent(navigator.userAgent)}%0A%0AURL%3A+${encodeURIComponent("<The_URL_Where_You_Find_The_Issue>")}%0A%0A%23%23+Context%0A%0A%2A%2APlease+replace+this+with+a+description+of+how+you+were+using+SurfingKeys.%2A%2A`;
  window.open(
    `https://github.com/Omochice/Surfingkeys/issues/new?title=${encodeURIComponent("")}&body=${description}`,
  );
});
