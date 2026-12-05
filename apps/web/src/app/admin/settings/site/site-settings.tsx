import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Globe } from "lucide-react";
import {
  DEFAULT_LOOK,
  LOOK_IDS,
  isLookId,
  resolveAllowedAttachmentTypes,
  resolveCustomAttachmentExtensions,
  type LookId,
} from "@lampstand/shared";
import { auth } from "@/lib/auth";
import { apiJson } from "@/lib/api";
import { TopBar } from "@/components/topbar";
import { PageTitle } from "@/components/page-title";
import { SettingsForm } from "@/components/settings-form";
import { SettingsNav } from "@/components/settings-nav";
import { AttachmentSettings } from "./attachment-settings";
import { HomePageSettings } from "./home-page-settings";
import { SITE_SECTIONS, siteSectionHref, siteSectionSettings, type SiteSection } from "./sections";

interface SettingsListResponse {
  items: Array<{ key: string; value: unknown }>;
}

/** One section of Site settings, under the menu that links them all. */
export async function SiteSettingsPage({ section }: { section: SiteSection }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");

  let current: Record<string, unknown> | null = null;
  let loadError = "";
  try {
    const res = await apiJson<SettingsListResponse>("/api/v1/settings");
    current = Object.fromEntries(res.items.map((i) => [i.key, i.value]));
  } catch (err) {
    loadError = (err as Error).message;
  }

  return (
    <>
      <TopBar />
      <main className="mx-auto max-w-6xl px-4 py-10">
        <nav aria-label="Breadcrumb" className="mb-3 text-sm">
          <Link
            href="/admin/settings"
            className="inline-flex items-center gap-1 text-brand-600 dark:text-brand-400 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to all settings
          </Link>
        </nav>
        <PageTitle icon={Globe}>Site settings</PageTitle>
        <div className="my-4">
          <SettingsNav
            label="Site settings sections"
            variant="tabs"
            items={SITE_SECTIONS.map((s) => ({ href: siteSectionHref(s), label: s.label }))}
          />
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400">{section.description}</p>

        {current ? (
          <SectionBody section={section} current={current} />
        ) : (
          <p className="mt-4 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-300">
            Cannot load settings ({loadError}). You don't have permission to manage these settings: ask a site admin.
          </p>
        )}
      </main>
    </>
  );
}

async function SectionBody({ section, current }: { section: SiteSection; current: Record<string, unknown> }) {
  if (section.panel === "home-page") {
    const rawEnabled = current["dashboard.enabled_themes"];
    const enabledThemes: LookId[] = Array.isArray(rawEnabled)
      ? LOOK_IDS.filter((id) => rawEnabled.includes(id))
      : [...LOOK_IDS];
    const rawStream = current["dashboard.stream_monitor_ids"];
    const streamMonitorIds = Array.isArray(rawStream)
      ? rawStream.filter((v): v is string => typeof v === "string")
      : [];
    // Only admins who can read monitors get the picker; the call fails for anyone else.
    const monitors = await apiJson<Array<{ id: string; name: string }>>("/api/v1/monitors")
      .then((rows) => rows.map((m) => ({ id: m.id, name: m.name })))
      .catch(() => null);
    const defaultTheme = current["dashboard.default_theme"];
    return (
      <HomePageSettings
        defaultTheme={isLookId(defaultTheme) ? defaultTheme : DEFAULT_LOOK}
        enabledThemes={enabledThemes}
        streamMonitorIds={streamMonitorIds}
        monitors={monitors}
      />
    );
  }

  if (section.panel === "attachments") {
    return (
      <AttachmentSettings
        allowed={resolveAllowedAttachmentTypes(current["attachments.allowed_types"])}
        custom={resolveCustomAttachmentExtensions(current["attachments.custom_extensions"])}
      />
    );
  }

  return (
    <SettingsForm
      // The form holds its own values: a new one per section, or moving between sections would keep the old fields.
      key={section.slug}
      known={siteSectionSettings(section).map((s) => ({
        key: s.key,
        type: s.type,
        label: s.label,
        description: s.description,
        defaultValue: s.defaultValue,
        category: s.category,
        choices: s.choices,
      }))}
      current={current}
      category="site"
    />
  );
}
