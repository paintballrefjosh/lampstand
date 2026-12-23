import { APP_VERSION } from "@lampstand/shared";
import { publicChrome } from "@/lib/public-chrome";
import { auth } from "@/lib/auth";
import { ChromeHeight } from "./chrome-height";
import { PresenceBeat } from "./presence-beat";

/**
 * Global app footer. Version on the left (with, for admins, how many people are online), an admin-configurable site message
 * on the right (`site.footer_message` in the settings table — leave blank to
 * hide the right side entirely).
 *
 * `site.sticky_footer` keeps it at the bottom of the window.
 */
export async function Footer() {
  const chrome = await publicChrome();
  // The heartbeat (and an admin's "N users online") only for someone signed in: the sign-in page has no session to report.
  const signedIn = !!(await auth())?.user;

  return (
    <footer className={`${chrome.stickyFooter ? "app-footer " : ""}print:hidden border-t border-slate-300 bg-white/90 backdrop-blur-sm text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/90 dark:text-slate-400`}>
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <span className="flex items-center gap-3">
          <span className="font-mono">{APP_VERSION}</span>
          {signedIn ? <PresenceBeat /> : null}
        </span>
        {chrome.footerMessage ? (
          <span className="truncate text-right">{chrome.footerMessage}</span>
        ) : (
          <span aria-hidden />
        )}
      </div>
      {chrome.stickyFooter ? <ChromeHeight name="--footer-h" /> : null}
    </footer>
  );
}
