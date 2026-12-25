/** The browser abilities `openUrlTab` uses; tests pass their own. */
export interface UrlTabBrowser {
  open(url: string, target: string): UrlTab | null;
  /** The player's activation, where the browser reports it. */
  readonly userActivation?: { readonly isActive: boolean } | undefined;
}

export interface UrlTab {
  opener: unknown;
  readonly document: {
    createElement(name: "a"): Pick<HTMLAnchorElement, "href" | "rel" | "click">;
  };
}

/**
 * Opens `url`, a canonical web address, in a new tab and says whether the browser opened one (SECURITY.md). Without the
 * player's recent activation it tries nothing, so the browser shows no warning about a blocked popup; where the browser
 * does not report activation, it tries. The page there reaches no opener and is sent no referrer; `window.open`'s own
 * features for that, `noopener` and `noreferrer`, would hide whether the tab opened.
 */
export function openUrlTab(url: string, browser: UrlTabBrowser = windowBrowser()): boolean {
  if (browser.userActivation?.isActive === false) return false;
  let tab: UrlTab | null;
  try {
    // No address: WebKit 27.2 keeps an "about:blank" that is asked for in the tab's history, before the page.
    tab = browser.open("", "_blank");
  } catch {
    return false;
  }
  if (tab === null) return false;
  tab.opener = null;
  // The blank page's own link: through `tab.location`, Chromium and Firefox send this page's origin as referrer.
  const link = tab.document.createElement("a");
  link.href = url;
  link.rel = "noreferrer";
  link.click();
  return true;
}

function windowBrowser(): UrlTabBrowser {
  return {
    open: (url, target) => window.open(url, target),
    userActivation: navigator.userActivation,
  };
}
