import { cache } from "react";
import { apiFetch } from "@/lib/api";

export interface PublicChrome {
  siteName: string;
  siteTagline: string;
  footerMessage: string;
  stickyHeader: boolean;
  stickyFooter: boolean;
}

/**
 * The settings the header and footer are drawn from, read once per request. The endpoint is `@Public()` on the api, so it works
 * on the sign-in page too; any failure falls back to the defaults so the page still renders.
 */
export const publicChrome = cache(async (): Promise<PublicChrome> => {
  const fallback: PublicChrome = { siteName: "", siteTagline: "", footerMessage: "", stickyHeader: true, stickyFooter: true };
  try {
    const res = await apiFetch("/api/v1/settings/public");
    if (res.ok) return { ...fallback, ...((await res.json()) as Partial<PublicChrome>) };
  } catch {
    // network failure during SSR
  }
  return fallback;
});
