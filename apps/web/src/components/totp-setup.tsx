"use client";

import { useEffect, useState } from "react";
import { signOut } from "next-auth/react";
import { ShieldCheck } from "lucide-react";
import { TotpPanel } from "@/app/me/security/totp-panel";

/**
 * All that is drawn for someone who must set up two-factor first (`totpSetupRequired` on /me): the API refuses them everything
 * else, so the root layout puts this in place of whatever page they opened.
 */
export function TotpSetup({ email }: { email: string }) {
  const [done, setDone] = useState(false);
  const [leaving, setLeaving] = useState(false);
  return (
    <main id="main" className="px-4 py-10" data-testid="totp-setup-required">
      <div className="mx-auto max-w-lg">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <ShieldCheck className="h-5 w-5 text-brand-600 dark:text-brand-400" aria-hidden /> Set up two-factor sign-in
        </h1>
        {done ? (
          <div role="status" className="mt-4 space-y-4 text-sm">
            <p>Two-factor is on. From now on you enter a code from your authenticator app after your password.</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md bg-brand-600 px-3 py-2 text-sm text-white hover:bg-brand-700"
            >
              Continue
            </button>
          </div>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              This site requires a second step at sign-in for your account. Set it up with an authenticator app (1Password, Authy, Google
              Authenticator and others) to continue. Nothing else opens until it is done.
            </p>
            <div className="mt-6 rounded-md border border-slate-300 p-5 dark:border-slate-800">
              <TotpPanel initialEnabled={false} onEnabled={() => setDone(true)} />
            </div>
            <p className="mt-6 text-sm text-slate-600 dark:text-slate-400">
              Signed in as {email}.{" "}
              <button
                type="button"
                disabled={leaving}
                onClick={() => {
                  setLeaving(true);
                  void fetch("/api/me/sessions/current", { method: "DELETE", credentials: "same-origin" })
                    .catch(() => undefined)
                    .finally(() => void signOut({ redirectTo: "/signin" }));
                }}
                className="underline hover:no-underline"
              >
                Sign out
              </button>
            </p>
          </>
        )}
      </div>
    </main>
  );
}

const RELOADED_AT = "lampstand.totp-setup-reload";

/**
 * For someone already browsing when an admin starts to require two-factor: the layout that shows the setup screen is not drawn
 * again on a click, so the top bar loads the page anew. At most once a minute, so it can never go round in circles.
 */
export function ReloadForTotpSetup() {
  useEffect(() => {
    try {
      if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT) ?? 0) < 60_000) return;
      sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    } catch {
      return; // no storage, no way to stop a loop
    }
    window.location.reload();
  }, []);
  return null;
}
