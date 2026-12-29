import Link from "next/link";
import { redirect } from "next/navigation";
import { User, ShieldCheck, Bell, CalendarDays, KeySquare } from "lucide-react";
import { NOTIFICATION_KINDS, type LookId, type NotificationKind } from "@lampstand/shared";
import { auth } from "@/lib/auth";
import { apiFetch, apiJson } from "@/lib/api";
import { TopBar } from "@/components/topbar";
import { PageTitle } from "@/components/page-title";
import { ProfileForm } from "./profile-form";
import { ProfileTabs } from "./profile-tabs";
import { PasswordForm } from "./password-form";
import { DisplayForm } from "./display-form";
import { HomeLookForm } from "./home-look-form";
import { NotificationPrefsForm, type PrefsResponse } from "./notification-prefs-form";
import { NotificationDeliveryForm, type LoadedDelivery } from "./notification-delivery-form";
import { PushPanel, type PushStatus } from "./push-panel";
import { PcLinkForm, type MyLink } from "./pc-link-form";

interface Me {
  id: string;
  email: string;
  name: string | null;
  groups: string[];
  permissions: string[];
  totpEnabled: boolean;
  pageWidth?: "fluid" | "narrow" | "standard" | "wide" | "custom";
  pageWidthPx?: number | null;
  mutedNotificationKinds?: string[];
}

export const dynamic = "force-dynamic";

/**
 * The Planning Center person this account is linked to, or null (also for someone who may not read Planning Center). Whether it
 * is set up at all is asked by the form: that check calls Planning Center itself, and a slow answer must not hold up this page.
 */
async function planningCenterLink(): Promise<MyLink | null> {
  try {
    const res = await apiFetch("/api/v1/planning-center/me/link");
    const body = res.ok ? await res.text() : "";
    return body ? (JSON.parse(body) as MyLink | null) : null;
  } catch {
    return null;
  }
}

export default async function ProfilePage() {
  const session = await auth();
  if (!session?.user) redirect("/signin");

  // Everything the forms show is read here: one that loaded its own after the page appeared grew by up to 2,000 px and pushed
  // the links below it away from under the pointer. Null when a read failed; the page still renders, and that form tries itself.
  const read = <T,>(path: string) => apiJson<T>(path).catch(() => null);
  const [me, homePrefs, delivery, push, prefs, pcLink] = await Promise.all([
    read<Me>("/api/v1/me"),
    read<{ theme: LookId | null; siteDefault: LookId; available: LookId[] }>("/api/v1/dashboard/prefs"),
    read<LoadedDelivery>("/api/v1/me/notification-delivery"),
    read<PushStatus>("/api/v1/me/push"),
    read<PrefsResponse>("/api/v1/me/notification-prefs"),
    planningCenterLink(),
  ]);

  return (
    <>
      <TopBar />
      <main className="mx-auto max-w-6xl px-4 py-10">
        <PageTitle icon={User}>Profile</PageTitle>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Signed in as {session.user.email}.
          {me && me.groups.length
            ? ` ${me.groups.length === 1 ? "Group" : "Groups"}: ${me.groups.join(", ")}.`
            : ""}
        </p>

        <ProfileTabs
          panels={{
            account: (
              <>
                <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                  <h2 className="text-lg font-medium">Profile</h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Your display name and sign-in email.
                  </p>
                  <div className="mt-4">
                    <ProfileForm
                      initialName={me?.name ?? ""}
                      initialEmail={me?.email ?? session.user.email ?? ""}
                    />
                  </div>
                </section>

                <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                  <h2 className="text-lg font-medium">Password</h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Pick a new password. The new password takes effect immediately.
                  </p>
                  <div className="mt-4">
                    <PasswordForm />
                  </div>
                </section>

                <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                  <h2 className="flex items-center gap-2 text-lg font-medium">
                    <CalendarDays className="h-5 w-5 text-brand-600 dark:text-brand-400" aria-hidden />
                    Planning Center
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Link your local account to a Planning Center person so service
                    assignments highlight you across the dashboard.
                  </p>
                  <div className="mt-4">
                    <PcLinkForm userEmail={me?.email ?? session.user.email ?? ""} initialLink={pcLink} />
                  </div>
                </section>
              </>
            ),
            display: (
              <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                <h2 className="text-lg font-medium">Display</h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Choose how page content fills the screen. Applies on every device.
                </p>
                <div className="mt-4">
                  <DisplayForm
                    initial={
                      me?.pageWidth && ["fluid", "narrow", "standard", "wide", "custom"].includes(me.pageWidth)
                        ? me.pageWidth
                        : "wide"
                    }
                    initialPx={typeof me?.pageWidthPx === "number" ? me.pageWidthPx : null}
                  />
                </div>

                {homePrefs ? (
                  <div id="home-look" className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800">
                    <h3 className="font-medium">Home page look</h3>
                    <p className="mt-1 mb-3 text-sm text-slate-500 dark:text-slate-400">
                      How the home page is laid out. You can also switch from the home page itself.
                    </p>
                    <HomeLookForm
                      initial={homePrefs.theme}
                      siteDefault={homePrefs.siteDefault}
                      available={homePrefs.available}
                    />
                  </div>
                ) : null}
              </section>
            ),
            notifications: (
              <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                <h2 className="flex items-center gap-2 text-lg font-medium">
                  <Bell className="h-5 w-5 text-brand-600 dark:text-brand-400" aria-hidden />
                  Notifications
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Choose which categories you&apos;re notified about. Enabled categories
                  always show in-app (bell + realtime); tick Email to also get an email,
                  or Push to get a notice on your phone or desktop. Turn a category off
                  to silence it entirely.
                </p>
                <h3 className="mt-5 text-sm font-semibold">When to notify me</h3>
                <div className="mt-3">
                  <NotificationDeliveryForm initial={delivery} />
                </div>
                <h3 className="mt-6 text-sm font-semibold">Push notifications</h3>
                <div className="mt-3">
                  <PushPanel initial={push} />
                </div>
                <h3 className="mt-6 text-sm font-semibold">What to notify me about</h3>
                <div className="mt-3">
                  <NotificationPrefsForm kinds={NOTIFICATION_KINDS as readonly NotificationKind[]} initial={prefs} push={push} />
                </div>
              </section>
            ),
            security: (
              <>
                <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                  <h2 className="flex items-center gap-2 text-lg font-medium">
                    <ShieldCheck className="h-5 w-5 text-brand-600 dark:text-brand-400" aria-hidden />
                    Security
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    {me?.totpEnabled
                      ? "Two-factor authentication is enabled."
                      : "Two-factor authentication is not enrolled."}
                  </p>
                  <Link
                    href="/me/security"
                    className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    Manage two-factor
                  </Link>
                </section>

                <section className="rounded-md border border-slate-300 p-5 dark:border-slate-800">
                  <h2 className="flex items-center gap-2 text-lg font-medium">
                    <KeySquare className="h-5 w-5 text-brand-600 dark:text-brand-400" aria-hidden />
                    API tokens
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Let a script or an AI agent use the dashboard&apos;s API as you, read-only or limited
                    to certain modules if you like.
                  </p>
                  <Link
                    href="/me/api-tokens"
                    className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    Manage API tokens
                  </Link>
                </section>
              </>
            ),
          }}
        />
      </main>
    </>
  );
}
