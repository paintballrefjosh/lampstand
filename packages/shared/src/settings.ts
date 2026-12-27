/**
 * Catalog of known DB-stored settings. Anything the operator can change at
 * runtime (without editing files) goes here. Future Phase 1+ wiring reads
 * values from the `settings` table using these keys.
 *
 * Truly bootstrap-time things — DB URL, AUTH_SECRET — stay in env
 * because they're needed before the DB is reachable. Everything else lives here.
 */

import { z } from "zod";
import { PERMISSIONS, type PermissionString } from "./permissions";
import { DEFAULT_UPDATE_INTERVAL, DEFAULT_UPDATE_REPOSITORY, UPDATE_KEYS, parseUpdateRepository, updateIntervalMinutes } from "./updates";
import { DEFAULT_LOOK, LOOK_IDS } from "./dashboard/themes";
import { INBOUND_AUTH_MODES, INBOUND_KEYS } from "./inbound-mail";
import { contactHostProblem, contactUrlProblem } from "./contact-host";
import { proPresenterHostProblem } from "./propresenter";
import { TEMPERATURE_UNIT_KEY, TEMPERATURE_UNITS } from "./temperature";
import { CLIENT_IP_KEYS, trustedProxiesProblem } from "./client-ip";
import { WIKI_REVIEW_DAYS_KEY, WIKI_REVIEW_DEFAULT_DAYS, WIKI_REVIEW_MAX_DAYS } from "./wiki-pages";
import {
  DEFAULT_ATTACHMENT_TYPES,
  MAX_CUSTOM_ATTACHMENT_EXTENSIONS,
  findAttachmentType,
  normaliseCustomExtension,
} from "./schemas/attachment";
import { OFFSITE_KEYS, OFFSITE_MAX_KEEP, normaliseOffsitePrefix } from "./backup-offsite";
import { REPORT_KEYS } from "./monthly-report";
import { ASSISTANT_KEYS, ASSISTANT_PROVIDERS } from "./assistant";
import { isForbiddenAlertAddress } from "./alert-channels";
import { SIGNAGE_KEYS, parseBulkWindow } from "./signage/settings";
import { parseCidrList } from "./signage/devices";
import { monitorScheduleProblem } from "./monitor-schedule";
import {
  ALERT_KEYS,
  ESCALATION_MAX_MIN,
  FLAP_DEFAULT_INCIDENTS,
  FLAP_DEFAULT_WINDOW_MIN,
  FLAP_MAX_WINDOW_MIN,
  STATUS_NOTICE_MAX,
} from "./alert-rules";

export type SettingType = "string" | "boolean" | "number" | "secret" | "json";

export interface KnownSetting<T = unknown> {
  key: string;
  type: SettingType;
  label: string;
  description: string;
  defaultValue: T;
  /** For a string setting with a fixed list of values: the form shows a drop-down instead of a text box. */
  choices?: ReadonlyArray<{ value: string; label: string }>;
  category:
    | "site"
    | "auth"
    | "google"
    | "microsoft"
    | "smtp"
    | "printers"
    | "propresenter"
    | "planning_center"
    | "monitoring"
    | "unifi"
    | "dns"
    | "ipam"
    | "ups"
    | "backup"
    | "helpdesk"
    | "tickets"
    | "wiki"
    | "assistant"
    | "livestreams"
    | "attendance"
    | "signage"
    | "loadbalancers"
    | "experimental";
}

/**
 * Load balancers (docs/load-balancers.md): the ACME account and the Cloudflare token for DNS-01. Managed on
 * /load-balancers/settings by the module's admin tier; the token is a secret (encrypted, answered "[saved]").
 */
/** What the DNS servers setting holds until an admin changes it. */
export const DEFAULT_LB_DNS_RESOLVERS = "1.1.1.1, 8.8.8.8, 9.9.9.9";

export const LOADBALANCER_KEYS = {
  acmeEmail: "loadbalancers.acme_email",
  acmeDirectory: "loadbalancers.acme_directory",
  acmeCustomUrl: "loadbalancers.acme_custom_url",
  cloudflareToken: "loadbalancers.cloudflare_token",
  /** Public DNS servers that DNS-01 asks for a zone's name servers (comma-separated addresses; empty = the system resolver only). */
  dnsResolvers: "loadbalancers.dns_resolvers",
  /** The ACME account's private key (PEM), generated once. Never returned by any route. */
  acmeAccountKey: "loadbalancers.acme_account_key",
} as const;

/** The choices of `site.color_theme`, with their names; "system" follows the device. */
export const COLOR_THEMES = { dark: "Dark", light: "Light", system: "Follow the device" } as const;
export type ColorTheme = keyof typeof COLOR_THEMES;
export function isColorTheme(value: unknown): value is ColorTheme {
  return typeof value === "string" && Object.hasOwn(COLOR_THEMES, value);
}

export const KNOWN_SETTINGS: ReadonlyArray<KnownSetting> = [
  // Assistant (docs/assistant.md). Managed by the Assistant admin tier (and site admins). Turning it on needs the readiness checklist (assistant.ts) all green.
  {
    key: ASSISTANT_KEYS.enabled,
    type: "boolean",
    label: "Assistant: switched on",
    description: "People in a group with the Assistant module can ask questions. Can only be switched on when the checklist on this page is all green; switching it off is always allowed.",
    defaultValue: false,
    category: "assistant",
  },
  {
    key: ASSISTANT_KEYS.provider,
    type: "string",
    label: "Provider",
    description: "anthropic (the Claude API) or openai_compatible (Ollama, llama.cpp, vLLM, LM Studio, OpenRouter, any /v1/chat/completions server).",
    defaultValue: "",
    category: "assistant",
  },
  {
    key: ASSISTANT_KEYS.baseUrl,
    type: "string",
    label: "Server address",
    description: "Required for an OpenAI-compatible server (e.g. http://gpu-box.lan:11434/v1). Optional for Anthropic (a gateway or proxy).",
    defaultValue: "",
    category: "assistant",
  },
  {
    key: ASSISTANT_KEYS.apiKey,
    type: "secret",
    label: "API key",
    description: "Required for Anthropic; optional for a server of your own that has no key.",
    defaultValue: "",
    category: "assistant",
  },
  {
    key: ASSISTANT_KEYS.model,
    type: "string",
    label: "Model",
    description: "The model id, e.g. a Claude model id, or qwen3:14b on Ollama. It must support tool calling and streaming.",
    defaultValue: "",
    category: "assistant",
  },
  {
    key: ASSISTANT_KEYS.verifyTls,
    type: "boolean",
    label: "Check the server's certificate",
    description: "Leave on. Off only for a server of your own with a self-signed certificate.",
    defaultValue: true,
    category: "assistant",
  },
  { key: ASSISTANT_KEYS.maxOutputTokens, type: "number", label: "Longest answer (tokens)", description: "Per model turn.", defaultValue: 1500, category: "assistant" },
  { key: ASSISTANT_KEYS.maxSteps, type: "number", label: "Lookups per question", description: "Model turns (rounds of lookups) per question, 1 to 12.", defaultValue: 6, category: "assistant" },
  { key: ASSISTANT_KEYS.timeoutSec, type: "number", label: "Time limit per answer (seconds)", description: "The whole answer, lookups included.", defaultValue: 120, category: "assistant" },
  { key: ASSISTANT_KEYS.priceIn, type: "number", label: "Price per million input tokens", description: "From the provider's price list, in your currency, for the budget. 0 for a model you run yourself.", defaultValue: 0, category: "assistant" },
  { key: ASSISTANT_KEYS.priceOut, type: "number", label: "Price per million output tokens", description: "As above, for output.", defaultValue: 0, category: "assistant" },
  { key: ASSISTANT_KEYS.monthlyBudget, type: "number", label: "Monthly budget", description: "Questions stop for the rest of the calendar month once it is spent. 0 = no cap, allowed only when both prices are 0.", defaultValue: 0, category: "assistant" },
  { key: ASSISTANT_KEYS.userRatePerMin, type: "number", label: "Questions per person per minute", description: "0 = no limit.", defaultValue: 6, category: "assistant" },
  { key: ASSISTANT_KEYS.userDaily, type: "number", label: "Questions per person per day", description: "0 = no limit.", defaultValue: 100, category: "assistant" },
  { key: ASSISTANT_KEYS.maxConcurrent, type: "number", label: "Questions at once (whole site)", description: "Across all nodes; matters for a single GPU box.", defaultValue: 2, category: "assistant" },
  { key: ASSISTANT_KEYS.retentionDays, type: "number", label: "Keep conversations (days)", description: "Older conversations are deleted. 0 keeps nothing once the answer has been given.", defaultValue: 30, category: "assistant" },

  // Site
  {
    key: "site.name",
    type: "string",
    label: "Site name",
    description: "Shown in the page title and emails.",
    defaultValue: "Lampstand",
    category: "site",
  },
  {
    key: "site.url",
    type: "string",
    label: "Site URL",
    description:
      "Public base URL of this dashboard, e.g. https://dashboard.mychurch.org — used to build clickable links in welcome, invite, reset, and notification emails. Set it for password-reset emails to work: a reset request comes from the public sign-in page, so the link cannot be taken from the request (that would let anyone point it at their own site), and without this setting (or APP_URL) the email carries a link that does not open. Invites sent by an admin fall back to the admin's own address.",
    defaultValue: "",
    category: "site",
  },
  {
    key: "site.tagline",
    type: "string",
    label: "Tagline",
    description: "Shown under the site name on sign-in.",
    defaultValue: "",
    category: "site",
  },
  {
    key: "site.signin_message",
    type: "string",
    label: "Sign-in page text",
    description:
      "A short line of text, such as a verse or a welcome, shown on the sign-in page (visible to anyone who opens it). Leave blank to hide.",
    defaultValue: "Nor do people light a lamp and put it under a basket, but on a stand, and it gives light to all in the house. \u2014 Matthew 5:15 (ESV)",
    category: "site",
  },
  {
    key: "site.color_theme",
    type: "string",
    label: "Default color theme",
    description:
      "What a browser shows until someone there switches between light and dark themselves; that choice is kept. Reload to see a change.",
    defaultValue: "dark",
    category: "site",
  },
  {
    key: "site.footer_message",
    type: "string",
    label: "Footer message",
    description:
      "Shown on the right side of the footer on every page. Use it for a copyright line, hosting credit, or contact info. Leave blank to hide.",
    defaultValue: "",
    category: "site",
  },
  {
    key: "site.sticky_header",
    type: "boolean",
    label: "Keep the header visible",
    description: "The top bar stays at the top of the window while a page scrolls. Reload to see a change.",
    defaultValue: true,
    category: "site",
  },
  {
    key: "site.sticky_footer",
    type: "boolean",
    label: "Keep the footer visible",
    description:
      "The footer stays at the bottom of the window while a page scrolls, except on the sign-in page. Reload to see a change.",
    defaultValue: true,
    category: "site",
  },
  {
    key: "site.timezone",
    type: "string",
    label: "Time zone",
    description:
      "IANA time zone of the church, for example Europe/London. Sets the home page's day boundaries and greeting. Defaults to UTC.",
    defaultValue: "UTC",
    category: "site",
  },
  {
    key: TEMPERATURE_UNIT_KEY,
    type: "string",
    label: "Temperature unit",
    description:
      "Unit for every temperature shown: host and signage readings, their charts and warnings. Readings are stored in Celsius whatever this is set to, so changing it loses nothing.",
    defaultValue: "F",
    choices: [
      { value: "F", label: "Fahrenheit (°F)" },
      { value: "C", label: "Celsius (°C)" },
    ],
      category: "site",
    },
    {
    key: UPDATE_KEYS.enabled,
    type: "boolean",
    label: "Check for new versions",
    description:
      "Regularly ask the server of the repository below whether its master branch has a newer version, and tell the site admins. Nothing about this site is sent beyond the request itself, which names the commit it runs. Nothing is installed.",
    defaultValue: true,
    category: "site",
  },
  {
    key: UPDATE_KEYS.interval,
    type: "string",
    label: "Check how often",
    description: "From 15 minutes to 30 days.",
    defaultValue: DEFAULT_UPDATE_INTERVAL,
    category: "site",
  },
  {
    key: UPDATE_KEYS.repository,
    type: "string",
    label: "Update repository",
    description: "The web address of the public repository checked for new versions: GitHub, GitLab, or Gitea/Forgejo, including one on your own network. Change it if you run your own fork or mirror.",
    defaultValue: DEFAULT_UPDATE_REPOSITORY,
    category: "site",
  },
  {
    key: "attachments.allowed_types",
    type: "json",
    label: "Allowed attachment types",
    description:
      "Content types people may upload as attachments (wiki, notes, tickets). A JSON list chosen from the built-in catalog; edit it on the Site page.",
    defaultValue: [...DEFAULT_ATTACHMENT_TYPES],
    category: "site",
  },
  {
    key: "attachments.custom_extensions",
    type: "json",
    label: "Custom attachment extensions",
    description:
      'Extra file extensions people may upload, for example ["dwg","vsdx"]. Matched by file name only, never checked against the file, and always stored as a download-only file. Edit them on the Site page.',
    defaultValue: [],
    category: "site",
  },
  {
    key: "dashboard.default_theme",
    type: "string",
    label: "Default home look",
    description:
      "The look of the home page for people who have not chosen one: tiles, start, nave, toward-sunday, glass, front-of-house, neon or matrix. People who cannot use it (Glass and Front of House need monitoring access) get the Start page.",
    defaultValue: DEFAULT_LOOK,
    category: "site",
  },
  {
    key: "dashboard.enabled_themes",
    type: "json",
    label: "Offered home looks",
    description:
      'JSON list of the looks people may choose from, for example ["tiles","start"]. Remove an id to switch that look off.',
    defaultValue: [...LOOK_IDS],
    category: "site",
  },
  {
    key: "dashboard.stream_monitor_ids",
    type: "json",
    label: "Stream monitors",
    description:
      'JSON list of monitor ids that must be up for the "Stream" readiness check. Leave empty to leave the check out.',
    defaultValue: [],
    category: "site",
  },
  // Auth — top-level toggles. Provider credentials live in each provider's
  // own category block so the operator can edit them from a dedicated page.
  {
    key: "auth.local.enabled",
    type: "boolean",
    label: "Allow local sign-in",
    description: "Email + password sign-in. If off, users must use a configured OAuth provider.",
    defaultValue: true,
    category: "auth",
  },
  {
    key: "auth.google.enabled",
    type: "boolean",
    label: "Allow sign-in with Google",
    description: "Master switch for Google OAuth. Leave on but with empty credentials to temporarily disable.",
    defaultValue: true,
    category: "auth",
  },
  {
    key: "auth.microsoft.enabled",
    type: "boolean",
    label: "Allow sign-in with Microsoft",
    description: "Master switch for Microsoft Entra ID / personal account sign-in.",
    defaultValue: false,
    category: "auth",
  },
  // API tokens (personal bearer tokens for scripts and agents).
  {
    key: "auth.api_tokens_enabled",
    type: "boolean",
    label: "Allow API tokens",
    description:
      "Lets users create personal API tokens for scripts and agents. Turning this off makes every existing token stop working straight away, without deleting any.",
    defaultValue: true,
    category: "auth",
  },
  {
    key: "auth.api_tokens_max_days",
    type: "number",
    label: "Longest API token lifetime (days)",
    description:
      "New tokens must expire within this many days. 0 also allows tokens that never expire, which work until someone revokes them.",
    defaultValue: 365,
    category: "auth",
  },
  {
    key: "auth.require_totp_admin",
    type: "boolean",
    label: "Require 2FA for admins",
    description:
      "When on, an admin without two-factor sees only the setup screen after signing in, and can read or change nothing until it is done. Off by default; turn it on once your admins have an authenticator app.",
    defaultValue: false,
    category: "auth",
  },
  {
    key: "auth.require_totp_all",
    type: "boolean",
    label: "Require 2FA for all users",
    description:
      "The same for everyone, including shared accounts on tablets and wall displays. Off by default.",
    defaultValue: false,
    category: "auth",
  },
  {
    key: "auth.rate_limit_per_minute",
    type: "number",
    label: "API requests per minute per IP",
    description:
      "Caps how many API requests one IP address may make per minute, to stop a runaway script or loop. A single page load makes about 15 requests, so keep this well above 300. Sign-in, 2FA and password-change attempts have their own fixed limit of 10 per minute. Takes effect within a minute; values below 60 are treated as 60.",
    defaultValue: 1200,
    category: "auth",
  },
  {
    key: CLIENT_IP_KEYS.trustedProxies,
    type: "string",
    label: "Trusted proxies",
    description:
      "The addresses or subnets of the load balancer or proxy in front of this site, separated by spaces or commas (10.0.0.0/24, 192.168.1.5). The site believes the forwarded client address only from these, so the address it records and rate-limits is the person's real one. Leave blank with strict mode off to believe whatever a request claims (anyone can then pick the address the site records for them). The Security overview shows what the site currently sees for you. Applies within a few seconds.",
    defaultValue: "",
    category: "auth",
  },
  {
    key: CLIENT_IP_KEYS.strict,
    type: "boolean",
    label: "Strict proxy mode",
    description:
      "Read the forwarded addresses from the right and take the first one that is not a trusted proxy. Use it when the proxy adds to the forwarded header rather than replacing it (nginx, HAProxy, most cloud load balancers), or with an empty list when nothing sits in front of this site. Off: the leftmost forwarded address is believed whenever the request came through a trusted proxy.",
    defaultValue: false,
    category: "auth",
  },
  {
    key: "audit.retention_days",
    type: "number",
    label: "Audit log retention (days)",
    description:
      "Audit rows older than this are pruned by a nightly job. 0 disables pruning. Defaults to a year.",
    defaultValue: 365,
    category: "site",
  },
  {
    key: "notifications.retention_days",
    type: "number",
    label: "Notification retention (days)",
    description:
      "Notifications older than this are removed from everyone's notification center by a background job, read or not. 0 keeps them all. Defaults to 180 days.",
    defaultValue: 180,
    category: "site",
  },
  {
    key: "notifications.push_enabled",
    type: "boolean",
    label: "Push notifications",
    description:
      "Let people turn on browser push notifications (Profile > Notifications). A push goes through the browser vendor's push service (Google, Apple or Mozilla), so this server needs outbound HTTPS to it; the message is encrypted for the one browser. Switch off to stop all pushes at once.",
    defaultValue: true,
    category: "site",
  },
  {
    key: "activity.retention_days",
    type: "number",
    label: "Activity feed retention (days)",
    description:
      "Activity feed events older than this are removed by a background job. 0 keeps them all. Defaults to 90 days.",
    defaultValue: 90,
    category: "site",
  },
  {
    key: REPORT_KEYS.enabled,
    type: "boolean",
    label: "Monthly report",
    description:
      "On the 1st of each month, send a short report of the month before (uptime, incidents, the helpdesk, backups, what renews next month) to the group below, in the bell and by email. The full report for any month is at /reports/monthly.",
    defaultValue: false,
    category: "site",
  },
  {
    key: REPORT_KEYS.group,
    type: "string",
    label: "Monthly report: who receives it",
    description: "The exact name of a group (Admin > Groups), for example your elders or the IT team. Blank sends it to the admin group. Members of that group can also open the report page.",
    defaultValue: "",
    category: "site",
  },
  {
    key: "monitoring.history_retention_days",
    type: "number",
    label: "Monitoring history retention (days)",
    description:
      "Resolved incidents, resolved switch drift and finished host update runs (with their output) older than this are removed by a background job. 0 keeps them all. Defaults to 365 days.",
    defaultValue: 365,
    category: "monitoring",
  },
  // Ticket SLAs. Targets are in minutes; "response" = time-to-first-engagement
  // (a non-creator comment or an assignment), "resolution" = time-to-status≥resolved.
  // 0 disables the clock for that priority. Default values are a starting
  // sketch for a small church IT team; tune in Tickets > Settings.
  {
    key: "tickets.sla.response_min.urgent",
    type: "number",
    label: "SLA — urgent: first-response (minutes)",
    description: "Target time from ticket creation to first staff response, for urgent tickets.",
    defaultValue: 60,
    category: "tickets",
  },
  {
    key: "tickets.sla.resolution_min.urgent",
    type: "number",
    label: "SLA — urgent: resolution (minutes)",
    description: "Target time from creation to status=resolved, for urgent tickets.",
    defaultValue: 240,
    category: "tickets",
  },
  {
    key: "tickets.sla.response_min.high",
    type: "number",
    label: "SLA — high: first-response (minutes)",
    description: "First-response target for high-priority tickets.",
    defaultValue: 240,
    category: "tickets",
  },
  {
    key: "tickets.sla.resolution_min.high",
    type: "number",
    label: "SLA — high: resolution (minutes)",
    description: "Resolution target for high-priority tickets.",
    defaultValue: 1440,
    category: "tickets",
  },
  {
    key: "tickets.sla.response_min.normal",
    type: "number",
    label: "SLA — normal: first-response (minutes)",
    description: "First-response target for normal tickets. 0 disables.",
    defaultValue: 1440,
    category: "tickets",
  },
  {
    key: "tickets.sla.resolution_min.normal",
    type: "number",
    label: "SLA — normal: resolution (minutes)",
    description: "Resolution target for normal tickets. 0 disables.",
    defaultValue: 4320,
    category: "tickets",
  },
  {
    key: "tickets.sla.response_min.low",
    type: "number",
    label: "SLA — low: first-response (minutes)",
    description: "First-response target for low-priority tickets. 0 disables.",
    defaultValue: 0,
    category: "tickets",
  },
  {
    key: "tickets.sla.resolution_min.low",
    type: "number",
    label: "SLA — low: resolution (minutes)",
    description: "Resolution target for low-priority tickets. 0 disables.",
    defaultValue: 0,
    category: "tickets",
  },
  {
    key: "tickets.sla.warn_percent",
    type: "number",
    label: "SLA - warn at (percent of the target)",
    description:
      "Tell the assignee (or the support team, if nobody has the ticket) when a ticket has used this much of a response or resolution target. 0 turns warnings off; breaches are always announced. Time spent waiting on the requester does not count.",
    defaultValue: 80,
    category: "tickets",
  },
  {
    key: WIKI_REVIEW_DAYS_KEY,
    type: "number",
    label: "Wiki - flag a page after (days)",
    description:
      "A wiki page is marked as needing a review when it has gone this many days without an edit or a \"still correct\" confirmation, and its owner is told once. A page can set its own time, or opt out. 0 turns the check off.",
    defaultValue: WIKI_REVIEW_DEFAULT_DAYS,
    category: "wiki",
  },
  // Helpdesk email: a mailbox the dashboard reads over IMAP to turn mail into tickets and ticket replies.
  {
    key: INBOUND_KEYS.enabled,
    type: "boolean",
    label: "Make tickets from email",
    description: "Read the mailbox below every minute. A new message opens a ticket for the person who sent it; a reply to a ticket mail adds a comment. Only accounts on this site are accepted.",
    defaultValue: false,
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.address,
    type: "string",
    label: "Help address",
    description: "The address people write to (for example help@church.org). Shown on the ticket pages, and used as Reply-To on ticket emails so a reply comes back here.",
    defaultValue: "",
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.host,
    type: "string",
    label: "IMAP server",
    description: "Host name of the mailbox's IMAP server, for example imap.gmail.com.",
    defaultValue: "",
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.port,
    type: "number",
    label: "IMAP port",
    description: "993 for TLS (the usual), 143 for STARTTLS.",
    defaultValue: 993,
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.secure,
    type: "boolean",
    label: "Use TLS from the start",
    description: "On for port 993. Off for port 143, which upgrades with STARTTLS.",
    defaultValue: true,
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.rejectUnauthorized,
    type: "boolean",
    label: "Verify the server's certificate",
    description: "Turn off only for a server on your own network with a self-signed certificate.",
    defaultValue: true,
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.username,
    type: "string",
    label: "Mailbox login",
    description: "Often the full address. For Gmail or Microsoft 365 use an app password, not the account's own.",
    defaultValue: "",
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.password,
    type: "secret",
    label: "Mailbox password",
    description: "Stored encrypted. Paired with the login.",
    defaultValue: "",
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.mailbox,
    type: "string",
    label: "Folder",
    description: "The folder to read. Mail is only read: nothing is marked, moved or deleted.",
    defaultValue: "INBOX",
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.auth,
    type: "string",
    label: "How sure to be of the sender",
    description:
      "Anyone can write any From address. strict: only mail your mail server confirmed with DMARC. aligned: also accept a DKIM or SPF pass for the sender's own domain. off: believe the From line (only for a mailbox nobody outside can write to).",
    defaultValue: "strict",
    category: "helpdesk",
  },
  {
    key: INBOUND_KEYS.authServer,
    type: "string",
    label: "Your mail server's name in its checks",
    description:
      "The first word of the Authentication-Results header your mailbox provider adds (open any received message, view its source: mx.google.com for Gmail). Only checks written by that server are believed. Required unless sender checks are off: while it is blank the mailbox is not read.",
    defaultValue: "",
    category: "helpdesk",
  },
  // Google Workspace
  {
    key: "google.oauth.client_id",
    type: "string",
    label: "Google OAuth Client ID",
    description: "From Google Cloud Console — Web application.",
    defaultValue: "",
    category: "google",
  },
  {
    key: "google.oauth.client_secret",
    type: "secret",
    label: "Google OAuth Client Secret",
    description: "Paired with the client ID.",
    defaultValue: "",
    category: "google",
  },
  {
    key: "google.workspace_domain",
    type: "string",
    label: "Workspace domain",
    description:
      "If set, accounts on this domain (e.g. mychurch.org) are auto-accepted into the default user group. Leave blank to allow any Google account. Clear it with the Clear button.",
    defaultValue: "",
    category: "google",
  },
  {
    key: "google.allow_external_with_approval",
    type: "boolean",
    label: "Allow external accounts (with admin approval)",
    description:
      "When on, any Google account (personal Gmail or another workspace) may sign in, but accounts outside the workspace domain land in a pending state with no access until an admin approves them under Admin > Users. Useful for volunteers. When off, a set workspace domain locks sign-in to that domain.",
    defaultValue: false,
    category: "google",
  },
  // Microsoft Entra ID / personal Microsoft accounts
  {
    key: "microsoft.oauth.client_id",
    type: "string",
    label: "Microsoft OAuth Application (Client) ID",
    description: "From Azure / Entra ID — App registrations → Overview.",
    defaultValue: "",
    category: "microsoft",
  },
  {
    key: "microsoft.oauth.client_secret",
    type: "secret",
    label: "Microsoft OAuth Client Secret",
    description: "Value of the client secret created under Certificates & secrets.",
    defaultValue: "",
    category: "microsoft",
  },
  {
    key: "microsoft.oauth.tenant",
    type: "string",
    label: "Microsoft tenant",
    description:
      "Tenant id, 'common' (work/school + personal), 'organizations' (work/school only), or 'consumers' (personal only). Default 'common'.",
    defaultValue: "common",
    category: "microsoft",
  },
  {
    key: "microsoft.allowed_domains",
    type: "string",
    label: "Allowed email domains",
    description:
      "Comma-separated list of domains permitted to sign in via Microsoft (e.g. 'mychurch.org,contoso.com'), matched against the account's sign-in name (user principal name). Required unless the tenant above is one specific tenant id: with 'common', 'organizations' or 'consumers' and no domains, Microsoft sign-in is refused.",
    defaultValue: "",
    category: "microsoft",
  },
  // SMTP
  {
    key: "smtp.host",
    type: "string",
    label: "SMTP host",
    description: "Hostname of the outbound mail server. Leave blank to disable email.",
    defaultValue: "",
    category: "smtp",
  },
  {
    key: "smtp.port",
    type: "number",
    label: "SMTP port",
    description: "Usually 587 for STARTTLS, 465 for implicit TLS, 25 for plain.",
    defaultValue: 587,
    category: "smtp",
  },
  {
    key: "smtp.username",
    type: "string",
    label: "SMTP username",
    description: "If your SMTP server requires authentication.",
    defaultValue: "",
    category: "smtp",
  },
  {
    key: "smtp.password",
    type: "secret",
    label: "SMTP password",
    description: "Paired with the username.",
    defaultValue: "",
    category: "smtp",
  },
  {
    key: "smtp.from_email",
    type: "string",
    label: "From address",
    description: "All outbound mail uses this as the From: address.",
    defaultValue: "noreply@lampstand.local",
    category: "smtp",
  },
  {
    key: "smtp.from_name",
    type: "string",
    label: "From name",
    description: "Display name on outbound mail.",
    defaultValue: "Lampstand",
    category: "smtp",
  },
  {
    key: "smtp.secure",
    type: "boolean",
    label: "Use TLS",
    description: "True for implicit TLS on port 465; false otherwise.",
    defaultValue: false,
    category: "smtp",
  },
  {
    key: "smtp.reject_unauthorized",
    type: "boolean",
    label: "Verify TLS certificate",
    description:
      "Reject mail relays presenting an untrusted/self-signed cert. Turn off only for internal relays where you trust the network path — leaves the connection open to MITM otherwise.",
    defaultValue: true,
    category: "smtp",
  },
  // Offsite backup copies (admin > Backups > Offsite)
  {
    key: OFFSITE_KEYS.enabled,
    type: "boolean",
    label: "Copy backups offsite",
    description:
      "Copy each scheduled backup to the second bucket below, so losing this machine does not lose the backups. Needs the endpoint, bucket and both keys first. The copy is the same file you can download from the Backups page: it holds everything in the database, so use a private bucket.",
    defaultValue: false,
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.endpoint,
    type: "string",
    label: "Endpoint",
    description:
      "host[:port] or a URL of an S3-compatible service, for example s3.eu-west-2.amazonaws.com or https://s3.us-west-004.backblazeb2.com. Not this site's own object store.",
    defaultValue: "",
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.bucket,
    type: "string",
    label: "Bucket",
    description: "An existing bucket. It must not be the one this site stores its files in.",
    defaultValue: "",
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.region,
    type: "string",
    label: "Region",
    description: "The bucket's region. Many services accept the default.",
    defaultValue: "us-east-1",
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.prefix,
    type: "string",
    label: "Folder",
    description: "A folder inside the bucket for these copies, for example lampstand/. Blank uses the top of the bucket.",
    defaultValue: "lampstand/",
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.accessKey,
    type: "string",
    label: "Access key",
    description:
      "Use a key that can write and list this bucket. Add delete too if copies older than 'Copies to keep' should be removed; without it they stay and a warning is shown.",
    defaultValue: "",
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.secretKey,
    type: "secret",
    label: "Secret key",
    description: "Paired with the access key. Stored encrypted.",
    defaultValue: "",
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.pathStyle,
    type: "boolean",
    label: "Path-style addressing",
    description: "Leave on for MinIO, Garage and most self-hosted stores. Turn off for AWS S3 if its bucket address requires it.",
    defaultValue: true,
    category: "backup",
  },
  {
    key: OFFSITE_KEYS.keep,
    type: "number",
    label: "Copies to keep",
    description: "How many of the newest copies stay in the bucket; older ones are deleted there. 0 keeps every copy.",
    defaultValue: 14,
    category: "backup",
  },
  // UniFi (Phase 2.2). Read-only views over the Network Application's REST API.
  {
    key: "unifi.controller_url",
    type: "string",
    label: "UniFi controller URL",
    description:
      "Base URL of the UniFi Network app (e.g. https://192.168.1.1 for UDM, or https://controller.local:8443).",
    defaultValue: "",
    category: "unifi",
  },
  {
    key: "unifi.api_key",
    type: "secret",
    label: "UniFi API key",
    description:
      "API key for the UniFi Network app (Settings → Admins → API Keys on UniFi OS 9+). Sent as X-API-Key.",
    defaultValue: "",
    category: "unifi",
  },
  {
    key: "unifi.site_id",
    type: "string",
    label: "UniFi site id",
    description: "Site identifier in the controller. Default is 'default'.",
    defaultValue: "default",
    category: "unifi",
  },
  {
    key: "unifi.protect_enabled",
    type: "boolean",
    label: "Read UniFi Protect cameras",
    description:
      "Also list the cameras of UniFi Protect (on the same UniFi OS console, with the same API key) on the Network (UniFi) tab, and include them in the device offline alerts. Leave off for a self-hosted Network controller, which has no Protect.",
    defaultValue: false,
    category: "unifi",
  },
  {
    key: "unifi.guest_ssid",
    type: "string",
    label: "Guest Wi-Fi network name",
    description: "The guest network's name (SSID), printed on guest Wi-Fi voucher cards so a visitor knows which network to join. Blank leaves it off.",
    defaultValue: "",
    category: "unifi",
  },
  {
    key: "unifi.verify_tls",
    type: "boolean",
    label: "Verify TLS certificate",
    description:
      "Off for self-signed controller certs (UDM out of the box). Turn on if you've installed a real cert.",
    defaultValue: false,
    category: "unifi",
  },
  {
    key: "unifi.alert_device_offline",
    type: "boolean",
    label: "Alert on UniFi device offline",
    description:
      "Notify monitoring admins (in-app + email) when a UniFi device (AP, switch, gateway) goes offline or recovers. Requires a configured controller.",
    defaultValue: false,
    category: "unifi",
  },
  // DNS (IT → DNS). A Technitium DNS Server cluster, driven over its
  // HTTP API. Only the cluster primary is configured here: it is the only node
  // that accepts zone edits, and it aggregates stats for the whole cluster.
  {
    key: "dns.primary_url",
    type: "string",
    label: "Technitium primary URL",
    description:
      "Base URL of the Technitium cluster primary's web console/API (e.g. https://dns1.int.example.org:53443). Change it after promoting a secondary.",
    defaultValue: "",
    category: "dns",
  },
  {
    key: "dns.api_token",
    type: "secret",
    label: "Technitium API token",
    description:
      "API token for a dedicated Technitium user (Administration → Sessions → Create Token). Needs View on Dashboard, Zones and Administration; edits in later phases also need Modify on Zones.",
    defaultValue: "",
    category: "dns",
  },
  {
    key: "dns.verify_tls",
    type: "boolean",
    label: "Verify Technitium TLS certificate",
    description:
      "Off for Technitium's self-signed certificate. Turn on if the web console has a trusted cert.",
    defaultValue: false,
    category: "dns",
  },
  {
    key: "dns.alert_unreachable",
    type: "boolean",
    label: "Alert when the Technitium primary is unreachable",
    description:
      "Notify monitoring admins (in-app + email) when the primary's API stops answering for 3 minutes, and when it recovers. Lookups keep working on the secondary; this is about edits and the IPAM sync. Silenced by maintenance mode.",
    defaultValue: false,
    category: "dns",
  },
  // IPAM -> DNS sync: A (+PTR) records for named hosts in subnets with
  // "Publish to DNS" on. Records it writes carry a managed-by comment and are
  // the only ones it ever changes.
  {
    key: "dns.sync_enabled",
    type: "boolean",
    label: "Sync IPAM hosts to DNS",
    description:
      "Write A (and PTR) records for named hosts in subnets with \"Publish to DNS\" on. Review the plan in the IPAM sync view on the DNS page before turning this on.",
    defaultValue: false,
    category: "dns",
  },
  {
    key: "dns.sync_zone",
    type: "string",
    label: "DNS sync zone",
    description:
      "Primary zone the sync writes A records into, e.g. int.example.org (avoid .local, which belongs to mDNS).",
    defaultValue: "",
    category: "dns",
  },
  {
    key: "dns.sync_ptr",
    type: "boolean",
    label: "Also write PTR records",
    description:
      "Write reverse (PTR) records into matching in-addr.arpa zones. A missing reverse zone is reported, never created silently.",
    defaultValue: true,
    category: "dns",
  },
  {
    key: "dns.record_ttl",
    type: "number",
    label: "Synced record TTL (seconds)",
    description: "TTL for records the sync writes. Short keeps DHCP address changes visible quickly.",
    defaultValue: 300,
    category: "dns",
  },
  {
    key: "dns.stale_days",
    type: "number",
    label: "Remove synced records after (days unseen)",
    description: "A synced record is removed once its host hasn't been seen up by the IPAM scanner for this many days.",
    defaultValue: 14,
    category: "dns",
  },
  // Printers — SNMP defaults + polling cadence. Per-printer values on the
  // `printers` rows override these when set.
  {
    key: "printers.default_snmp_version",
    type: "string",
    label: "Default SNMP version",
    description: "Used when a printer row doesn't specify its own. v1 or v2c.",
    defaultValue: "v2c",
    category: "printers",
  },
  {
    key: "printers.default_snmp_community",
    type: "string",
    label: "Default SNMP community",
    description: "Read community used when a printer row doesn't set its own (most printers ship with 'public').",
    defaultValue: "public",
    category: "printers",
  },
  {
    key: "printers.snmp_timeout_ms",
    type: "number",
    label: "SNMP timeout (ms)",
    description: "How long to wait for an SNMP reply before marking the printer red.",
    defaultValue: 3000,
    category: "printers",
  },
  {
    key: "printers.poll_interval_min",
    type: "number",
    label: "Background poll interval (minutes)",
    description: "How often the API polls every enabled printer for status + supplies.",
    defaultValue: 5,
    category: "printers",
  },
  {
    key: "printers.fiery_timeout_ms",
    type: "number",
    label: "Fiery REST timeout (ms)",
    description: "Timeout for the Fiery queue-depth HTTP call on Fiery printers.",
    defaultValue: 5000,
    category: "printers",
  },
  // ProPresenter, as set up before there could be several (migration 0119). The computers are rows of `propresenters` now; the
  // `propresenter-adopt` job makes the first one from these while there is none, which also covers an older backup. They stay
  // here for that, for the release before this one, and so that a stored password is still known to be a secret. No page shows them.
  {
    key: "propresenter.host",
    type: "string",
    label: "ProPresenter host",
    description: "Hostname or IP of the machine running ProPresenter 7.",
    defaultValue: "",
    category: "propresenter",
  },
  {
    key: "propresenter.port",
    type: "number",
    label: "ProPresenter HTTP port",
    description: "Network interface port set in PP7 → Preferences → Network. Default 1025.",
    defaultValue: 1025,
    category: "propresenter",
  },
  {
    key: "propresenter.password",
    type: "secret",
    label: "ProPresenter remote password",
    description: "Password set on the PP7 Network preferences pane. Empty if none.",
    defaultValue: "",
    category: "propresenter",
  },
  // Planning Center. Server-to-server uses a Personal Access Token (app-id +
  // secret) sent as HTTP Basic. Create one at
  // https://api.planningcenteronline.com/oauth/applications  (Personal Access
  // Tokens) — needs at least the Services product enabled on the account.
  {
    key: "planning_center.app_id",
    type: "string",
    label: "Planning Center app id",
    description: "Personal Access Token application id (the username half of Basic auth).",
    defaultValue: "",
    category: "planning_center",
  },
  {
    key: "planning_center.secret",
    type: "secret",
    label: "Planning Center secret",
    description: "Personal Access Token secret (the password half of Basic auth).",
    defaultValue: "",
    category: "planning_center",
  },
  {
    key: "planning_center.default_service_type_id",
    type: "string",
    label: "Default service type id",
    description:
      "Numeric id of the Service Type the dashboard tile shows by default (find it under Services → a service → URL, e.g. /service_types/12345).",
    defaultValue: "",
    category: "planning_center",
  },
  // Attendance (docs/attendance.md). Managed on /attendance/settings by the module's admin tier.
  {
    key: "attendance.live_counts_for_viewers",
    type: "boolean",
    label: "Show live counts to viewers",
    description:
      "While an event is on, people with read-only access (the user tier) can see the numbers as they are counted. Off: they see an event's figure only after it has ended. Counters and admins always see live numbers.",
    defaultValue: false,
    category: "attendance",
  },
  // Livestreams (docs/livestreams.md). Every key is optional: a public stream is read from its page or link without any. The
  // platforms' APIs only add "is it live" for private streams and the viewer count. Managed by the Livestreams admin tier.
  {
    key: "livestreams.youtube_api_key",
    type: "secret",
    label: "YouTube Data API key",
    description: "Optional. Adds the viewer count and the start time of a YouTube stream (one unit of the daily quota per check).",
    defaultValue: "",
    category: "livestreams",
  },
  {
    key: "livestreams.twitch_client_id",
    type: "string",
    label: "Twitch client ID",
    description: "Optional, from dev.twitch.tv (an application with no redirect needed). Adds the viewer count.",
    defaultValue: "",
    category: "livestreams",
  },
  {
    key: "livestreams.twitch_client_secret",
    type: "secret",
    label: "Twitch client secret",
    description: "The secret of the same application.",
    defaultValue: "",
    category: "livestreams",
  },
  {
    key: "livestreams.facebook_page_token",
    type: "secret",
    label: "Facebook page access token",
    description: "Optional. A long-lived page token with pages_read_engagement: says whether a private Facebook stream is live, and the viewer count.",
    defaultValue: "",
    category: "livestreams",
  },
  {
    key: "livestreams.resi_client_id",
    type: "string",
    label: "Resi API client ID",
    description: "Optional, from Resi Studio (Settings > API; the Go Live API needs the Pro plan or above). Lists your encoders to link a stream to one.",
    defaultValue: "",
    category: "livestreams",
  },
  {
    key: "livestreams.resi_client_secret",
    type: "secret",
    label: "Resi API client secret",
    description: "The secret of the same client. Only reads are made with it: the dashboard never starts or stops a Resi stream.",
    defaultValue: "",
    category: "livestreams",
  },
  {
    key: "livestreams.max_concurrent_samples",
    type: "number",
    label: "Samples at once (per node)",
    description: "How many streams one node reads sound and picture from at the same time (1 to 4). Each uses some CPU for a few seconds.",
    defaultValue: 2,
    category: "livestreams",
  },
  {
    key: LOADBALANCER_KEYS.acmeEmail,
    type: "string",
    label: "ACME account e-mail",
    description: "The address the certificate authority sends expiry and account notices to. Optional for Let's Encrypt, but recommended.",
    defaultValue: "",
    category: "loadbalancers",
  },
  {
    key: LOADBALANCER_KEYS.acmeDirectory,
    type: "string",
    label: "Certificate authority",
    description: "production (Let's Encrypt, trusted, rate limited), staging (for tests, not trusted) or custom (the address below).",
    defaultValue: "production",
    category: "loadbalancers",
  },
  {
    key: LOADBALANCER_KEYS.acmeCustomUrl,
    type: "string",
    label: "Custom ACME directory address",
    description: "Used only when the authority is custom. An https address, such as the directory of a test authority.",
    defaultValue: "",
    category: "loadbalancers",
  },
  {
    key: LOADBALANCER_KEYS.cloudflareToken,
    type: "secret",
    label: "Cloudflare API token",
    description: "For DNS-01 certificates and Cloudflare DNS records. Needs Zone Read and DNS Edit on the zones used. Stored encrypted.",
    defaultValue: "",
    category: "loadbalancers",
  },
  {
    key: LOADBALANCER_KEYS.dnsResolvers,
    type: "string",
    label: "DNS servers for certificate checks",
    description:
      "DNS-01 asks these servers (tried in order) for the zone's name servers, then asks those name servers for the temporary TXT record. Use public servers so an internal DNS server that is authoritative for the name is not consulted. Addresses separated by commas; empty means the system resolver only.",
    defaultValue: DEFAULT_LB_DNS_RESOLVERS,
    category: "loadbalancers",
  },
  {
    key: LOADBALANCER_KEYS.acmeAccountKey,
    type: "secret",
    label: "ACME account key",
    description: "The private key of the certificate authority account. Created the first time a certificate is issued; never shown.",
    defaultValue: "",
    category: "loadbalancers",
  },
  // Signage (docs/signage.md section 6). Managed by the Signage admin tier on the module's own pages (/signage/settings),
  // not under Admin > Settings. Applied to every Pi by setup and "Apply again", and checked on every poll.
  {
    key: SIGNAGE_KEYS.setupUsername,
    type: "string",
    label: "Setup login: user name",
    description: "The user name set in Raspberry Pi Imager for every new Pi. Used once per Pi, to install the dashboard's key.",
    defaultValue: "",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.setupPassword,
    type: "secret",
    label: "Setup login: password",
    description: "The password set in Raspberry Pi Imager. Stored encrypted; with 'Lock the setup password' on it stops working on each Pi once setup has finished.",
    defaultValue: "",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.loginAccount,
    type: "string",
    label: "Account the dashboard logs in as",
    description: "dedicated (an account named signage, created by setup, recommended) or setup (keep using the Imager account).",
    defaultValue: "dedicated",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.lockSetupPassword,
    type: "boolean",
    label: "Lock the setup password",
    description: "Once the dashboard's key works, the Imager account's password is locked, so nobody can log in to the Pi with it.",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.refusePasswordLogin,
    type: "boolean",
    label: "Refuse password logins over SSH",
    description: "On: SSH accepts keys only. Off: the Pi's own rule is left as it is (Raspberry Pi OS accepts passwords unless Imager was set to keys only).",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.refuseRootLogin,
    type: "boolean",
    label: "Refuse root logins over SSH",
    description: "On: root can never log in over SSH. Off: the Pi's own rule is left as it is (on Raspberry Pi OS root has no password and no key, so it cannot log in anyway).",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.allowOnlyLogin,
    type: "boolean",
    label: "Only the dashboard's account may log in",
    description: "SSH refuses every account except the one the dashboard uses.",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.onlyDashboard,
    type: "boolean",
    label: "Only the dashboard may connect",
    description: "The dashboard's key works only from the dashboard's own addresses (learned from each login), plus any listed below.",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.extraSources,
    type: "string",
    label: "Also allow from",
    description: "Extra addresses or subnets the dashboard may connect from (comma separated, e.g. 10.0.5.0/24). Needed when the Pis see the dashboard through NAT.",
    defaultValue: "",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.restrictKey,
    type: "boolean",
    label: "Restrict the dashboard's key to signage commands",
    description: "The key can only run the signage commands: no shell, no file transfer, no port forwarding (recommended).",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.firewall,
    type: "boolean",
    label: "Firewall on each Pi",
    description: "Drops every incoming connection except SSH from the allowed addresses. Applied with an automatic undo if the dashboard cannot log in afterwards.",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.readOnlyRoot,
    type: "boolean",
    label: "Read-only system (overlay)",
    description: "Protects the SD card when someone pulls the power. Updates and setup changes then need a reboot, which the dashboard does.",
    defaultValue: true,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.osUpdates,
    type: "boolean",
    label: "Install OS updates automatically",
    description: "Off: a Pi installs operating system updates only when someone presses Install OS updates on its page. Reaches a Pi when its settings are applied.",
    defaultValue: true,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.osUpdateWindow,
    type: "string",
    label: "OS update window",
    description: "When each Pi installs its operating system updates, in the site's time zone, e.g. Tue 02:00-04:00 (the same day-and-time format as monitor schedules).",
    defaultValue: "Tue 02:00-04:00",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.ntpServer,
    type: "string",
    label: "Time server",
    description: "Blank = Raspberry Pi OS's own. A Pi plays only its fallback and skips power times until its clock is synced.",
    defaultValue: "",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.setHostname,
    type: "boolean",
    label: "Name each Pi after its device",
    description: "Setup sets the Pi's host name from the name given in the dashboard.",
    defaultValue: true,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.discoverNamePattern,
    type: "string",
    label: "Pi names look like",
    description: "Names (UniFi, DNS) that mark an address as a Pi during discovery, e.g. tv-* or raspberrypi*. Blank = raspberrypi*.",
    defaultValue: "",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.notifyNewPis,
    type: "boolean",
    label: "Tell Signage admins about new Pis",
    description: "Continuous discovery sends a notice when it finds a Pi that is not set up.",
    defaultValue: true,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.bulkWindow,
    type: "string",
    label: "Large copies window",
    description: "Files over 50 MB are copied to the Pis only during this time (unless a screen needs them within a day), e.g. 00:00-05:00.",
    defaultValue: "00:00-05:00",
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.liveMaxMinutes,
    type: "number",
    label: "Live feed time limit (minutes)",
    description: "A TV left on the live feed goes back to the slides after this long, in case the timer is never stopped. 0 = no limit.",
    defaultValue: 90,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.powerTimes,
    type: "boolean",
    label: "Use power times",
    description:
      "Shows the Power page, where TVs switch on and off at set hours. Off (the default): a schedule entry with \"Switch the TVs on for it\" ticked turns the TVs on, and one with \"Switch the TVs off when it ends\" ticked turns them off. Turning this off keeps the times already entered, but they stop applying.",
    defaultValue: false,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.checkGraceMinutes,
    type: "number",
    label: "Screen check grace period (minutes)",
    description:
      "While a schedule entry is running or a TV should be on, the dashboard checks that the TV is on, the Pi reports, its content is current and nothing is wrong. After a start or a content change a screen has this long to settle before a mismatch is raised as an error (0 to 120).",
    defaultValue: 5,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.clockWarnSeconds,
    type: "number",
    label: "Pi clock warning (seconds)",
    description: "A Pi whose clock is further than this from the dashboard's gets a warning. Schedules run on the Pi's own clock.",
    defaultValue: 5,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.clockErrorSeconds,
    type: "number",
    label: "Pi clock error (seconds)",
    description: "A Pi whose clock is further than this from the dashboard's gets an error.",
    defaultValue: 60,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.thumbnailMinutes,
    type: "number",
    label: "Screen picture refresh (minutes)",
    description: "How often the dashboard asks each Pi that is showing something for a picture of its TV, for the Screens page. 0 = never (the page then shows the first picture of what is scheduled).",
    defaultValue: 10,
    category: "signage",
  },
  {
    key: SIGNAGE_KEYS.keyGeneration,
    type: "number",
    label: "Dashboard key generation",
    description: "Changed by Rotate key on the Devices page; do not edit by hand.",
    defaultValue: 1,
    category: "signage",
  },
  // Infrastructure monitoring (agentless: SSH / Proxmox API / Docker over SSH).
  // Per-target connection, credentials, interval and alert thresholds live on the
  // target rows (edited at /monitoring/infra). These are global collector knobs;
  // changes take effect on the next API restart.
  {
    key: "monitoring.maintenance_mode",
    type: "boolean",
    label: "Maintenance mode (silence alerts)",
    description:
      "When on, monitoring alert notifications (infrastructure thresholds, service up/down, UniFi device offline) are suppressed. Incidents are still recorded so history stays intact — only the in-app/email fan-out is paused. Toggle from the switch at the top of any Monitoring tab, which can give it an end time.",
    defaultValue: false,
    category: "monitoring",
  },
  {
    key: "monitoring.maintenance_until",
    type: "string",
    label: "Maintenance mode ends at",
    description:
      "When maintenance mode has an end time (ISO date and time, e.g. 2026-10-16T18:00:00Z), alerts resume by themselves then. Blank means no end. Set from the switch at the top of any Monitoring tab, which offers 1 hour to 24 hours; a background job turns the switch off once the time has passed.",
    defaultValue: "",
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.flapIncidents,
    type: "number",
    label: "Flapping: incidents that count as flapping",
    description:
      "A service that goes down this many times within the window below is called flapping: you get one notice that it is unstable, the individual down and up notices stop, and one more when it has settled (stayed in one state for the whole window). 0 turns this off.",
    defaultValue: FLAP_DEFAULT_INCIDENTS,
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.flapWindowMin,
    type: "number",
    label: "Flapping: window (minutes)",
    description: "How far back to count incidents, and how long a service must stay in one state before it counts as settled.",
    defaultValue: FLAP_DEFAULT_WINDOW_MIN,
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.reminderAfterMin,
    type: "number",
    label: "Escalation: remind after (minutes)",
    description:
      "An incident nobody has acknowledged is announced again to the usual alert recipients after this many minutes (once). Acknowledge it from its page to stop the escalation. 0 turns reminders off.",
    defaultValue: 0,
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.groupAfterMin,
    type: "number",
    label: "Escalation: tell the second group after (minutes)",
    description: "An incident still unacknowledged after this many minutes is also sent to the group named below (once). 0 turns this off.",
    defaultValue: 0,
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.escalationGroup,
    type: "string",
    label: "Escalation: second group",
    description: "The exact name of a group (Admin > Groups) whose members are told when an incident has gone unacknowledged. They need no access to Monitoring: their notice links to the status page.",
    defaultValue: "",
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.statusNotice,
    type: "string",
    label: "Status page: notice",
    description: "One line shown at the top of the status page for everybody who signs in, for example 'Wi-Fi work in the sanctuary on Saturday morning'. Blank shows nothing.",
    defaultValue: "",
    category: "monitoring",
  },
  {
    key: ALERT_KEYS.statusPublic,
    type: "boolean",
    label: "Status page: also public",
    description:
      "Also publish the status page at /public-status, readable without signing in (for the congregation: 'the livestream is having trouble'). It shows exactly what the signed-in page shows: the names you chose, their state and the notice. Off by default.",
    defaultValue: false,
    category: "monitoring",
  },
  {
    key: "monitoring.tick_seconds",
    type: "number",
    label: "Collector tick interval (seconds)",
    description:
      "How often the collector wakes to poll targets that are due. Individual targets still poll at their own configured interval; this is the scheduler granularity.",
    defaultValue: 15,
    category: "monitoring",
  },
  {
    key: "monitoring.poll_concurrency",
    type: "number",
    label: "Poll concurrency",
    description: "Maximum number of targets polled at once. Raise for larger fleets.",
    defaultValue: 6,
    category: "monitoring",
  },
  // IPAM — periodic sweep of the managed subnets (Monitoring → IPAM). Ranges
  // are added manually or discovered from Cisco/UniFi; these knobs govern the
  // background scanner. Changes take effect on the next sweep.
  {
    key: "monitoring.ipam_scan_enabled",
    type: "boolean",
    label: "Enable IPAM scanning",
    description:
      "Master switch for the background subnet sweep. Off leaves the inventory static (you can still add subnets and scan on demand).",
    defaultValue: false,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_scan_interval_min",
    type: "number",
    label: "IPAM scan interval (minutes)",
    description: "How often every scan-enabled subnet is swept for live hosts.",
    defaultValue: 60,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_concurrency",
    type: "number",
    label: "IPAM scan concurrency",
    description: "How many host probes run at once within a subnet sweep. Raise for faster (noisier) scans.",
    defaultValue: 32,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_host_timeout_ms",
    type: "number",
    label: "IPAM per-host timeout (ms)",
    description: "How long to wait for an ICMP reply or TCP handshake before treating a host as down.",
    defaultValue: 1000,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_dns_lookup",
    type: "boolean",
    label: "IPAM reverse DNS lookup",
    description: "Resolve each live host's PTR record to a hostname during the sweep.",
    defaultValue: true,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_netbios",
    type: "boolean",
    label: "IPAM NetBIOS name lookup",
    description: "Query each live host for its NetBIOS name (nbstat, UDP/137) — useful for naming Windows hosts.",
    defaultValue: false,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_unifi_names",
    type: "boolean",
    label: "IPAM UniFi name lookup",
    description:
      "Name live hosts from the UniFi controller's client list (operator alias or DHCP hostname). This is where phone/IoT names come from — those devices only announce over link-local mDNS, which never reaches the off-subnet scanner.",
    defaultValue: true,
    category: "ipam",
  },
  {
    key: "monitoring.ipam_tcp_ports",
    type: "string",
    label: "IPAM TCP fallback ports",
    description:
      "Comma-separated TCP ports probed when a host doesn't answer ICMP; a completed handshake OR a refusal counts the host as up. e.g. 22,80,443,445,3389.",
    defaultValue: "22,80,443,445,3389,139,7,9100,62078",
    category: "ipam",
  },
  // UPS (SNMP, UPS-MIB / RFC 1628). SNMP defaults + polling cadence; per-UPS
  // values on the `ups_devices` rows override these when set.
  {
    key: "monitoring.ups_default_snmp_version",
    type: "string",
    label: "UPS default SNMP version",
    description: "Used when a UPS row doesn't specify its own. v1 or v2c.",
    defaultValue: "v2c",
    category: "ups",
  },
  {
    key: "monitoring.ups_default_snmp_community",
    type: "string",
    label: "UPS default SNMP community",
    description: "Read community used when a UPS row doesn't set its own (most ship with 'public').",
    defaultValue: "public",
    category: "ups",
  },
  {
    key: "monitoring.ups_snmp_timeout_ms",
    type: "number",
    label: "UPS SNMP timeout (ms)",
    description: "How long to wait for an SNMP reply before marking the UPS unreachable.",
    defaultValue: 3000,
    category: "ups",
  },
  {
    key: "monitoring.ups_poll_interval_min",
    type: "number",
    label: "UPS poll interval (minutes)",
    description: "How often the API polls every enabled UPS for battery, load, and runtime.",
    defaultValue: 5,
    category: "ups",
  },
] as const;

export const settingKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9._-]{0,127}$/, "lowercase, digits, dot, underscore, dash; must start with a letter");

export function findKnownSetting(key: string): KnownSetting | undefined {
  return KNOWN_SETTINGS.find((s) => s.key === key);
}

/**
 * Per-category management permission. A category maps to the permission that
 * lets a *module* admin manage that category's settings (including secrets)
 * without being a full site admin. `null` means the category is core site
 * administration: only `site:admin` may write it (a `settings:read:any` role
 * may still read it, redacted).
 *
 * Authorization semantics (enforced in the settings controller):
 *   - canWrite(category) = site:admin OR holds the category's manage permission
 *   - canRead(category)  = canWrite OR settings:read:any
 *   - a `secret` value is returned unredacted only when the caller canWrite.
 * Keys with no known category fall through to site:admin only.
 */
export const SETTING_CATEGORY_MANAGE_PERMISSION: Record<string, PermissionString | null> = {
  site: null,
  auth: null,
  google: null,
  microsoft: null,
  smtp: null,
  backup: null,
  // The Assistant module's admin tier (docs/module-settings.md D3). It decides where wiki, ticket and live-system content is
  // sent, so the setup checklist, the audit log and the recorded privacy acknowledgement are what guard it.
  assistant: PERMISSIONS.ASSISTANT_ADMIN,
  helpdesk: PERMISSIONS.TICKETS_ADMIN,
  tickets: PERMISSIONS.TICKETS_ADMIN,
  wiki: PERMISSIONS.WIKI_ADMIN,
  experimental: null,
  printers: PERMISSIONS.PRINTERS_ADMIN,
  propresenter: PERMISSIONS.PROPRESENTER_ADMIN,
  planning_center: PERMISSIONS.PLANNING_CENTER_ADMIN,
  monitoring: PERMISSIONS.MONITORS_WRITE_ANY,
  unifi: PERMISSIONS.MONITORS_WRITE_ANY,
  dns: PERMISSIONS.MONITORS_WRITE_ANY,
  ipam: PERMISSIONS.MONITORS_WRITE_ANY,
  ups: PERMISSIONS.MONITORS_WRITE_ANY,
  livestreams: PERMISSIONS.LIVESTREAMS_ADMIN,
  attendance: PERMISSIONS.ATTENDANCE_ADMIN,
  signage: PERMISSIONS.SIGNAGE_ADMIN,
  loadbalancers: PERMISSIONS.LOADBALANCERS_ADMIN,
};

/** Category of a known setting key, or null when the key isn't in the catalog. */
export function settingCategory(key: string): string | null {
  return findKnownSetting(key)?.category ?? null;
}

/**
 * Module-admin permission that manages a category, or null when the category is
 * core site administration (or unknown). Unknown categories return null, which
 * the controller treats as "site:admin only".
 */
export function categoryManagePermission(category: string | null): PermissionString | null {
  if (category === null) return null;
  return SETTING_CATEGORY_MANAGE_PERMISSION[category] ?? null;
}

/**
 * Cross-setting invariants for boolean "enable" toggles: a provider can't be
 * switched on until its credentials exist. The toggle and the credentials live
 * in different categories (the toggle under `auth`, the secrets under the
 * provider's own page), so this can't be a single-form check — the API enforces
 * it in `settings.set` and the settings UI uses the same data to disable the
 * toggle with a hint. Workspace/tenant domain is deliberately NOT required:
 * blank means "allow any account", which is how external sign-in works.
 */
export interface TogglePrerequisite {
  /** Boolean setting that may only be set true once every `requires` key is non-empty. */
  toggleKey: string;
  /** Setting keys that must each hold a non-empty value first. */
  requires: string[];
  /** Provider name for error/hint copy. */
  providerLabel: string;
  /** What is being switched on, for the error ("Google sign-in"); defaults to `<providerLabel> sign-in`. */
  enablesLabel?: string;
  /** Settings category slug (`/admin/settings/<slug>`) where `requires` are edited. */
  categorySlug: string;
}

export const TOGGLE_PREREQUISITES: ReadonlyArray<TogglePrerequisite> = [
  {
    toggleKey: "auth.google.enabled",
    requires: ["google.oauth.client_id", "google.oauth.client_secret"],
    providerLabel: "Google",
    categorySlug: "google",
  },
  {
    toggleKey: "auth.microsoft.enabled",
    requires: ["microsoft.oauth.client_id", "microsoft.oauth.client_secret"],
    providerLabel: "Microsoft",
    categorySlug: "microsoft",
  },
  {
    toggleKey: "dns.sync_enabled",
    requires: ["dns.primary_url", "dns.api_token", "dns.sync_zone"],
    providerLabel: "DNS sync",
    categorySlug: "dns",
  },
  {
    toggleKey: INBOUND_KEYS.enabled,
    requires: [INBOUND_KEYS.host, INBOUND_KEYS.username, INBOUND_KEYS.password, INBOUND_KEYS.address],
    providerLabel: "Helpdesk email",
    enablesLabel: "tickets from email",
    categorySlug: "helpdesk",
  },
  {
    toggleKey: OFFSITE_KEYS.enabled,
    requires: [OFFSITE_KEYS.endpoint, OFFSITE_KEYS.bucket, OFFSITE_KEYS.accessKey, OFFSITE_KEYS.secretKey],
    providerLabel: "Offsite backups",
    enablesLabel: "offsite backups",
    categorySlug: "backup",
  },
];

export function findTogglePrerequisite(key: string): TogglePrerequisite | undefined {
  return TOGGLE_PREREQUISITES.find((t) => t.toggleKey === key);
}

/** Reads "1.1.1.1, 8.8.8.8 2606:4700:4700::1111": IPv4 and IPv6 addresses split on commas or spaces, anything else is `bad`. */
export function parseDnsResolverList(text: string): { servers: string[]; bad: string[] } {
  const servers: string[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)) {
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
    const okV4 = !!v4 && v4.slice(1).every((n) => Number(n) <= 255);
    const okV6 = !v4 && /^[0-9a-f:.]+$/i.test(raw) && (raw.match(/:/g) ?? []).length >= 2 && raw.length <= 45 && !/:::|[0-9a-f]{5}/i.test(raw);
    if (okV4 || okV6) servers.push(raw);
    else bad.push(raw);
  }
  return { servers: [...new Set(servers)], bad };
}

/**
 * Extra validation for settings whose value has a fixed shape. Returns an error message, or null
 * when the value is acceptable (or the key has no special rule).
 */
export function validateSettingValue(key: string, value: unknown): string | null {
  const isLook = (v: unknown) => typeof v === "string" && (LOOK_IDS as readonly string[]).includes(v);
  switch (key) {
    case LOADBALANCER_KEYS.acmeDirectory:
      return value === "production" || value === "staging" || value === "custom" ? null : "Choose production, staging or custom.";
    case LOADBALANCER_KEYS.acmeCustomUrl:
      // An address the dashboard connects to: the same rules as the other connectors (no loopback, link-local or stack names).
      if (typeof value !== "string") return "Enter a web address, like https://acme.example.org/directory.";
      if (value.trim() !== "" && !/^https:\/\//i.test(value.trim())) return "Use an https address, such as https://acme.example.org/directory.";
      return contactUrlProblem(value, { allowShortNames: true });
    case LOADBALANCER_KEYS.dnsResolvers: {
      // Asked over DNS (UDP/TCP 53), not HTTP: it only takes addresses, never names, so there is nothing to resolve or redirect.
      if (typeof value !== "string") return "Enter IP addresses separated by commas.";
      const { servers, bad } = parseDnsResolverList(value);
      if (bad.length) return `Not an IP address: ${bad.join(", ")}`;
      return servers.length > 6 ? "Use at most 6 servers." : null;
    }
    case SIGNAGE_KEYS.loginAccount:
      return value === "dedicated" || value === "setup" ? null : "Enter dedicated or setup.";
    case SIGNAGE_KEYS.setupUsername:
      return typeof value === "string" && /^([a-z_][a-z0-9_-]{0,31})?$/.test(value.trim()) ? null : "Enter a Linux user name (lower case letters, digits, - and _).";
    case SIGNAGE_KEYS.extraSources: {
      if (typeof value !== "string") return "Enter addresses or subnets separated by commas.";
      const { bad } = parseCidrList(value);
      return bad.length ? `Not an address or subnet: ${bad.join(", ")}` : null;
    }
    case SIGNAGE_KEYS.osUpdateWindow:
      return typeof value === "string" && value.trim() !== "" ? monitorScheduleProblem(value) : "Enter days and times, e.g. Tue 02:00-04:00.";
    case SIGNAGE_KEYS.bulkWindow:
      return typeof value === "string" && parseBulkWindow(value) ? null : "Enter a time range like 00:00-05:00.";
    case SIGNAGE_KEYS.ntpServer:
      return typeof value === "string" && /^[A-Za-z0-9.:-]{0,253}$/.test(value.trim()) ? null : "Enter just a host name or address.";
    case SIGNAGE_KEYS.liveMaxMinutes:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1440 ? null : "A whole number of minutes from 0 (no limit) to 1440.";
    case SIGNAGE_KEYS.checkGraceMinutes:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 120 ? null : "A whole number of minutes from 0 to 120.";
    case SIGNAGE_KEYS.clockWarnSeconds:
    case SIGNAGE_KEYS.clockErrorSeconds:
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 86_400 ? null : "A whole number of seconds from 1 to 86400.";
    case SIGNAGE_KEYS.thumbnailMinutes:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1440 ? null : "A whole number of minutes from 0 (never) to 1440.";
    case SIGNAGE_KEYS.keyGeneration:
      return typeof value === "number" && Number.isInteger(value) && value >= 1 ? null : "A whole number, 1 or more.";
    case UPDATE_KEYS.interval:
      return updateIntervalMinutes(value) !== null ? null : "Enter a time from 15 minutes to 30 days.";
    case UPDATE_KEYS.repository: {
      const form = "Enter the repository's full web address, for example https://github.com/owner/name.";
      if (typeof value !== "string") return form;
      if (value.trim() === "") return null;
      return parseUpdateRepository(value) ? contactUrlProblem(value) : form;
    }
    case "site.color_theme":
      return isColorTheme(value) ? null : `Choose one of: ${Object.keys(COLOR_THEMES).join(", ")}.`;
    case "site.timezone": {
      if (typeof value !== "string" || value.trim() === "") {
        return "Enter an IANA time zone, for example Europe/London.";
      }
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
      } catch {
        return `"${value}" is not a known time zone. Use an IANA name such as Europe/London.`;
      }
      return null;
    }
    case TEMPERATURE_UNIT_KEY:
      return (TEMPERATURE_UNITS as readonly unknown[]).includes(value) ? null : "Choose Celsius or Fahrenheit.";
    case "attachments.allowed_types":
      return Array.isArray(value) && value.every((v) => typeof v === "string" && findAttachmentType(v))
        ? null
        : "Enter a JSON list using only content types from the attachment catalog.";
    case "attachments.custom_extensions": {
      if (!Array.isArray(value)) return "Enter a JSON list of file extensions.";
      if (value.length > MAX_CUSTOM_ATTACHMENT_EXTENSIONS) {
        return `At most ${MAX_CUSTOM_ATTACHMENT_EXTENSIONS} custom extensions.`;
      }
      for (const v of value) {
        if (typeof v !== "string") return "Enter a JSON list of file extensions.";
        const r = normaliseCustomExtension(v);
        if (!r.ok) return r.error;
      }
      return null;
    }
    case INBOUND_KEYS.host:
      if (typeof value !== "string" || !/^[A-Za-z0-9.-]{0,253}$/.test(value.trim())) return "Enter just the host name, without a scheme, port or path.";
      return contactHostProblem(value);
    // Connectors the dashboard reaches out to on the church network. A one-word name is still accepted (these have always been
    // typed that way: `pp7-mac`, `unifi`), but never this machine, link-local or one of the stack's own containers; the
    // connecting code asks again on the address DNS gives (`outboundFetch` in the API).
    case "propresenter.host":
      if (typeof value !== "string") return "Enter just the host name or address, without a scheme, port or path.";
      return value.trim() === "" ? null : proPresenterHostProblem(value);
    case "propresenter.port":
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535 ? null : "Enter a port from 1 to 65535.";
    case "unifi.controller_url":
    case "dns.primary_url":
      if (typeof value !== "string") return "Enter a web address, like https://192.168.1.1.";
      return contactUrlProblem(value, { allowShortNames: true });
    case INBOUND_KEYS.port:
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535 ? null : "Enter a port from 1 to 65535.";
    case INBOUND_KEYS.mailbox:
      return typeof value === "string" && value.trim() !== "" && value.length <= 100 && !/[\u0000-\u001f]/.test(value) ? null : "Enter a folder name, for example INBOX.";
    case INBOUND_KEYS.address:
      return typeof value === "string" && (value === "" || /^[^\s@<>"]+@[^\s@<>".]+(?:\.[^\s@<>".]+)+$/.test(value)) ? null : "Enter an email address, for example help@church.org.";
    case CLIENT_IP_KEYS.trustedProxies:
      return trustedProxiesProblem(value);
    case INBOUND_KEYS.authServer:
      return typeof value === "string" && /^[A-Za-z0-9.-]{0,253}$/.test(value.trim()) ? null : "Enter just the server name, for example mx.google.com.";
    case INBOUND_KEYS.auth:
      return typeof value === "string" && (INBOUND_AUTH_MODES as readonly string[]).includes(value) ? null : `Choose one of: ${INBOUND_AUTH_MODES.join(", ")}.`;
    case WIKI_REVIEW_DAYS_KEY:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= WIKI_REVIEW_MAX_DAYS
        ? null
        : `Enter a whole number of days from 0 to ${WIKI_REVIEW_MAX_DAYS}.`;
    case "tickets.sla.warn_percent":
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 95 ? null : "Enter a whole number from 0 to 95.";
    case ALERT_KEYS.flapIncidents:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 50 ? null : "Enter a whole number from 0 to 50.";
    case ALERT_KEYS.flapWindowMin:
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= FLAP_MAX_WINDOW_MIN
        ? null
        : `Enter a whole number of minutes from 1 to ${FLAP_MAX_WINDOW_MIN}.`;
    case ALERT_KEYS.reminderAfterMin:
    case ALERT_KEYS.groupAfterMin:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= ESCALATION_MAX_MIN
        ? null
        : `Enter a whole number of minutes from 0 to ${ESCALATION_MAX_MIN}.`;
    case ASSISTANT_KEYS.provider:
      return value === "" || (typeof value === "string" && (ASSISTANT_PROVIDERS as readonly string[]).includes(value))
        ? null
        : "Choose anthropic or openai_compatible.";
    case ASSISTANT_KEYS.baseUrl: {
      if (value === "") return null;
      if (typeof value !== "string") return "Enter an address.";
      let u: URL;
      try {
        u = new URL(value);
      } catch {
        return "Enter a full address, like http://gpu-box.lan:11434/v1.";
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") return "Only http and https addresses.";
      if (u.username || u.password) return "Put the key in the API key field, not in the address.";
      if (isForbiddenAlertAddress(u.hostname)) return "That address is this machine or link-local (where cloud metadata services live) and is not allowed.";
      return null;
    }
    case ASSISTANT_KEYS.model:
      return typeof value === "string" && value.length <= 200 ? null : "Enter a model id.";
    case ASSISTANT_KEYS.maxOutputTokens:
      return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 32_000 ? null : "Enter 100 to 32000.";
    case ASSISTANT_KEYS.maxSteps:
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 12 ? null : "Enter 1 to 12.";
    case ASSISTANT_KEYS.timeoutSec:
      return typeof value === "number" && Number.isInteger(value) && value >= 10 && value <= 600 ? null : "Enter 10 to 600 seconds.";
    case ASSISTANT_KEYS.priceIn:
    case ASSISTANT_KEYS.priceOut:
    case ASSISTANT_KEYS.monthlyBudget:
      return typeof value === "number" && value >= 0 && value <= 1_000_000 ? null : "Enter a number from 0.";
    case ASSISTANT_KEYS.userRatePerMin:
    case ASSISTANT_KEYS.userDaily:
    case ASSISTANT_KEYS.retentionDays:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000 ? null : "Enter a whole number from 0.";
    case ASSISTANT_KEYS.maxConcurrent:
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 20 ? null : "Enter 1 to 20.";
    case ALERT_KEYS.escalationGroup:
    case REPORT_KEYS.group:
      return typeof value === "string" && value.length <= 100 ? null : "Enter a group name.";
    case ALERT_KEYS.statusNotice:
      return typeof value === "string" && value.length <= STATUS_NOTICE_MAX && !/[\u0000-\u0008\u000b-\u001f]/.test(value)
        ? null
        : `Enter one line of text, ${STATUS_NOTICE_MAX} characters at most.`;
    case OFFSITE_KEYS.prefix: {
      if (typeof value !== "string") return "Enter a folder name, or leave it blank.";
      const r = normaliseOffsitePrefix(value);
      return r.ok ? null : r.error;
    }
    case OFFSITE_KEYS.endpoint:
      if (typeof value !== "string") return "Enter the service's host name or URL.";
      return /[\s]/.test(value) ? "The endpoint cannot contain spaces." : null;
    case OFFSITE_KEYS.keep:
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= OFFSITE_MAX_KEEP
        ? null
        : `Enter a whole number from 0 to ${OFFSITE_MAX_KEEP}.`;
    case "dashboard.default_theme":
      return isLook(value) ? null : `Choose one of: ${LOOK_IDS.join(", ")}.`;
    case "dashboard.enabled_themes":
      return Array.isArray(value) && value.every(isLook)
        ? null
        : `Enter a JSON list using only: ${LOOK_IDS.join(", ")}.`;
    case "dashboard.stream_monitor_ids":
      return Array.isArray(value) && value.every((v) => typeof v === "string")
        ? null
        : "Enter a JSON list of monitor ids.";
    default:
      return null;
  }
}
