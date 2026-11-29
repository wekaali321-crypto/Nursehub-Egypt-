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

/** Calls showAds for the placeholders on the current page, after they are in the DOM. */
export function useEzoicPage() {
  const { pathname } = useLocation();
  const on = adsAllowed(pathname);
  useEffect(() => {
    if (!on) return;
    const ids = [EZOIC_IDS.top, EZOIC_IDS.bottom];
    const t = window.setTimeout(() => queue(() => window.ezstandalone!.showAds(...ids)), 0);
    return () => {
      window.clearTimeout(t);
      queue(() => window.ezstandalone!.destroyPlaceholders(...ids));
    };
  }, [pathname, on]);
  return on;
}

export function EzoicSlot({ id }: { id: number }) {
  return <div id={`ezoic-pub-ad-placeholder-${id}`} />;
}
