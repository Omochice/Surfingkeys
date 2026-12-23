import { issueReportURL } from "@sk/adapter/issueReport";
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
  window.open(
    issueReportURL({
      title: "",
      description: "",
      pageURL: "<The_URL_Where_You_Find_The_Issue>",
    }),
  );
});
