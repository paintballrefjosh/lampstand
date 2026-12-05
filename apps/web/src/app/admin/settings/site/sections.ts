/**
 * The sections of Site settings, in menu order. Each is its own page under /admin/settings/site.
 * General has no key list: it shows every "site" setting that no other section claims, so a new
 * setting appears there until it is given a better home.
 */
import {
  ATTACHMENT_CUSTOM_EXTENSIONS_SETTING,
  ATTACHMENT_TYPES_SETTING,
  KNOWN_SETTINGS,
  REPORT_KEYS,
  UPDATE_KEYS,
} from "@lampstand/shared";

export interface SiteSection {
  /** Last part of the address; empty for General. */
  slug: string;
  label: string;
  description: string;
  keys: readonly string[];
  /** Which purpose-built form edits the keys; without one they go in the generic settings form. */
  panel?: "home-page" | "attachments";
}

export const GENERAL_SECTION: SiteSection = {
  slug: "",
  label: "General",
  description: "Site name, address, sign-in page text, colour theme, footer, fixed header and footer, time zone and units.",
  keys: [],
};

export const SITE_SECTIONS: readonly SiteSection[] = [
  GENERAL_SECTION,
  {
    slug: "home-page",
    label: "Home page",
    description: "The default and offered home page looks, and stream monitors.",
    keys: ["dashboard.default_theme", "dashboard.enabled_themes", "dashboard.stream_monitor_ids"],
    panel: "home-page",
  },
  {
    slug: "attachments",
    label: "Attachments",
    description: "The file types people can upload.",
    keys: [ATTACHMENT_TYPES_SETTING, ATTACHMENT_CUSTOM_EXTENSIONS_SETTING],
    panel: "attachments",
  },
  {
    slug: "notifications",
    label: "Notifications and reports",
    description: "Push notifications and the monthly report.",
    keys: ["notifications.push_enabled", REPORT_KEYS.enabled, REPORT_KEYS.group],
  },
  {
    slug: "retention",
    label: "Data retention",
    description: "How long the audit log, notifications and activity feed are kept.",
    keys: ["audit.retention_days", "notifications.retention_days", "activity.retention_days"],
  },
  {
    slug: "updates",
    label: "Updates",
    description: "Whether, how often and where to check for new versions.",
    keys: [UPDATE_KEYS.enabled, UPDATE_KEYS.interval, UPDATE_KEYS.repository],
  },
];

export function siteSectionHref(section: SiteSection): string {
  return section.slug ? `/admin/settings/site/${section.slug}` : "/admin/settings/site";
}

/** The "site" settings shown on a section, in catalogue order. */
export function siteSectionSettings(section: SiteSection) {
  const claimed = new Set(SITE_SECTIONS.flatMap((s) => s.keys));
  return KNOWN_SETTINGS.filter(
    (s) => s.category === "site" && (section.slug ? section.keys.includes(s.key) : !claimed.has(s.key)),
  );
}
