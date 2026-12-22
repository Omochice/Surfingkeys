const REMEMBERED_TITLES = 1000;
const RETRIES = 10;

function findTitle(): Element | undefined {
  return Array.from(document.getElementsByTagName("title")).find(
    (title: Element) =>
      title instanceof HTMLTitleElement || title.parentNode === document.documentElement,
  );
}

/** Keeps a prefix in front of a non-empty page title; the result applies a changed prefix. */
export function keepTitlePrefix(getPrefix: () => string): () => void {
  const pageTitles = new Map<string, string>();
  let written = { text: "", pageTitle: "" };
  let awaitingAnswer = false;
  let retriesLeft = RETRIES;

  const remember = (text: string, pageTitle: string) => {
    pageTitles.delete(text);
    pageTitles.set(text, pageTitle);
    const [oldest] = pageTitles.keys();
    if (pageTitles.size > REMEMBERED_TITLES && oldest != null) {
      pageTitles.delete(oldest);
    }
  };

  const awaitAnswer = () => {
    awaitingAnswer = true;
    // A timeout would be throttled in a background tab, and the titles set meanwhile left bare.
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      awaitingAnswer = false;
      port1.close();
      // Retrying without a limit would never end on a page that corrects every title it did not set.
      if (retriesLeft > 0 && !document.title.includes(written.text)) {
        retriesLeft--;
        write();
      }
    };
    port2.postMessage(null);
  };

  const observe = () => {
    // Observing the title alone would miss the page adding or replacing the element.
    observer.observe(document.head ?? document.documentElement, { childList: true });
    const title = findTitle();
    if (title) {
      observer.observe(title, { characterData: true, childList: true, subtree: true });
    }
  };

  const write = () => {
    observe();
    const pageTitle = pageTitles.get(document.title) ?? document.title;
    const text = getPrefix() + pageTitle;
    if (pageTitle === "" || text === document.title) {
      return;
    }
    document.title = text;
    written = { text: document.title, pageTitle };
    remember(written.text, pageTitle);
    awaitAnswer();
  };

  const update = () => {
    retriesLeft = RETRIES;
    write();
  };

  const observer = new MutationObserver(() => {
    if (!awaitingAnswer) {
      update();
      return;
    }
    // Writing again would hang the tab on a page that corrects every title it did not set.
    observe();
    if (document.title.includes(written.text)) {
      remember(document.title, written.pageTitle);
    }
  });
  update();
  return update;
}
