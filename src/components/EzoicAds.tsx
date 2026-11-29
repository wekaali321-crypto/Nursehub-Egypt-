import { useEffect } from "react";
import { useLocation, matchPath } from "react-router-dom";

/**
 * Ezoic ad placeholders for the public pages (standalone JavaScript integration; loader scripts live in index.html).
 * The site is a single-page app, so each route change re-renders the placeholders and asks Ezoic to fill them again;
 * the previous ones are destroyed first so the same ids are never shown twice.
 * Placeholder ids must exist in the Ezoic dashboard (Ad Placeholders): 101 = under the header, 103 = bottom of the page.
 */
declare global {
  interface Window { ezstandalone?: { cmd: Array<() => void>; showAds: (...ids: number[]) => void; destroyPlaceholders: (...ids: number[]) => void } }
}

export const EZOIC_IDS = { top: 101, bottom: 103 } as const;

// Pages without ads: sign-in, the student dashboard, checkout/orders and the offline shift tools.
const NO_ADS = ["/login", "/register", "/forgot", "/reset-password", "/dashboard", "/checkout", "/order/:invoiceNo", "/shift"];

export function adsAllowed(pathname: string): boolean {
  return !NO_ADS.some((path) => matchPath({ path, end: true }, pathname));
}

function queue(fn: () => void) {
  const ez = (window.ezstandalone = window.ezstandalone || ({ cmd: [] } as never));
  ez.cmd = ez.cmd || [];
  ez.cmd.push(fn);
}

/**
 * Waits until the page text stops changing (lazy chunks and data have rendered), so Ezoic's word-count check
 * does not see a half-loaded page. Gives up after ~4 s and shows the ads anyway.
 */
function whenContentSettled(cb: () => void): () => void {
  let last = -1, tries = 0, timer = 0;
  const tick = () => {
    const len = (document.querySelector("main") ?? document.body).textContent?.length ?? 0;
    if ((len === last && len > 200) || ++tries > 13) return cb();
    last = len;
    timer = window.setTimeout(tick, 300);
  };
  timer = window.setTimeout(tick, 300);
  return () => window.clearTimeout(timer);
}

let firstView = true;

/**
 * Shows the ads for the current page once its content has rendered.
 * First page load: showAds(101, 103), one call listing the ids (Ezoic "Placement IDs").
 * Later route changes (no reload): showAds() with no ids, which Ezoic documents for single-page apps:
 * it fills every placeholder on the new page and also refreshes the anchor and video ad locations.
 * The old page's placeholders are destroyed when it is left, never earlier.
 */
export function useEzoicPage() {
  const { pathname } = useLocation();
  const on = adsAllowed(pathname);
  useEffect(() => {
    if (!on) return;
    const ids = [EZOIC_IDS.top, EZOIC_IDS.bottom];
    const cancel = whenContentSettled(() => {
      const first = firstView;
      firstView = false;
      queue(() => (first ? window.ezstandalone!.showAds(...ids) : window.ezstandalone!.showAds()));
    });
    return () => {
      cancel();
      queue(() => window.ezstandalone!.destroyPlaceholders(...ids));
    };
  }, [pathname, on]);
  return on;
}

export function EzoicSlot({ id }: { id: number }) {
  return <div id={`ezoic-pub-ad-placeholder-${id}`} />;
}
