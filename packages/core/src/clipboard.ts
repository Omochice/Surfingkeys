import { markAutoFocus } from "./domFlags";
import type { EngineEnv } from "./engineEnv";
import { actionWithSelectionPreserved, setSanitizedContent, showBanner } from "./utils";

type Clipboard = {
  read(onReady: (response: { data: string }) => void): void;
  write(text: string): void;
};

function createClipboard(env: EngineEnv): Clipboard {
  const { notify, getBrowserName } = env;
  const holder = document.createElement("textarea");
  holder.contentEditable = "true";
  markAutoFocus(holder);
  holder.id = "sk_clipboard";

  function clipboardActionWithSelectionPreserved(cb: (selection: Selection | null) => void): void {
    actionWithSelectionPreserved((selection: Selection | null) => {
      // Appending to an editable body would put the holder inside the page's own editable content.
      document.documentElement.appendChild(holder);

      cb(selection);

      holder.remove();
    });
  }

  return {
    /** Read the clipboard; `onReady` receives a response whose `data` is the content. */
    read(onReady) {
      if (
        getBrowserName() === "Firefox" &&
        typeof navigator.clipboard === "object" &&
        typeof navigator.clipboard.readText === "function"
      ) {
        navigator.clipboard.readText().then((data) => {
          // Calling onReady straight from the promise would break UI operations such as
          // Front.openOmnibar.
          setTimeout(() => {
            onReady({ data });
          }, 0);
        });
        return;
      }
      clipboardActionWithSelectionPreserved(() => {
        holder.value = "";
        setSanitizedContent(holder, "");
        holder.focus();
        document.execCommand("paste");
      });
      let data = holder.value;
      if (data === "") {
        data = holder.innerHTML.replaceAll(/<br>/gi, "\n");
      }
      onReady({ data });
    },

    /** Write text to the clipboard. */
    write(text) {
      const cb = () => {
        showBanner("Copied: " + text);
      };
      // navigator.clipboard.writeText does not work on http site, and in chrome's background script.
      if (getBrowserName() === "Chrome") {
        clipboardActionWithSelectionPreserved(() => {
          holder.value = text;
          holder.select();
          document.execCommand("copy");
          holder.value = "";
        });
        cb();
      } else {
        notify("writeClipboard", { text });
        cb();
      }
    },
  };
}

export default createClipboard;
