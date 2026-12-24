/**
 * What a backup does with each table. EVERY table in the schema must have an entry here
 * (a unit test fails when one is added without a decision), because "do we back this up,
 * and what does a restore do to it" is not something to leave to a default.
 *
 *  - `data`  is saved in every backup and brought back by a restore: rows that changed are
 *            put back as they were, rows added since are deleted, rows deleted since are
 *            re-created.
 *  - `skip`  is not saved and a restore leaves it alone: history and logs that must not be
 *            rewound (the audit log), data the app rebuilds by itself (polled caches,
 *            metrics), per-node runtime state (leases, events, queues) and the backup
 *            tables themselves.
 *
 * `volatile` columns hold values that pollers and background jobs rewrite constantly (a
 * monitor's last check time, a printer's toner level). They are saved, but a comparison
 * ignores them and a restore leaves a live row's values alone: otherwise every diff would
 * be full of "changes" nobody made, and a restore would rewind live device state.
 * `sensitive` columns are never shown in a comparison, only that they differ.
 * `label` names the columns that describe a row to a person.
 */
export type TablePolicy = "data" | "skip";

export interface TableInfo {
  policy: TablePolicy;
  /** Section of the comparison report. */
  group: string;
  /** What a person calls this table. */
  title: string;
  label?: string[];
  volatile?: string[];
  sensitive?: string[];
  /** Why a `skip` table is skipped. */
  reason?: string;
  /**
   * Columns filled from a sequence. A restore writes explicit values, which does not move the
   * sequence, so afterwards it is moved past the largest value or the next new row would reuse a number.
   */
  sequences?: Array<{ column: string; sequence: string }>;
}

const PEOPLE = "People and access";
const SETTINGS = "Settings";
const HELPDESK = "Helpdesk";
const WIKI = "Wiki";
const NOTES = "Notes";
const CHECKLISTS = "Checklists";
const MONITORING = "Monitoring";
const ASSETS = "Assets and rooms";
const LIVESTREAMS = "Livestreams";
const ATTENDANCE = "Attendance";
const SIGNAGE = "Signage";
const PRINTERS = "Printers";
const FILES = "Files";
const OTHER = "Other";

const runtime = (title: string, reason: string): TableInfo => ({ policy: "skip", group: OTHER, title, reason });
const rebuilt = (title: string): TableInfo => ({ policy: "skip", group: MONITORING, title, reason: "Rebuilt by the pollers." });

export const TABLE_REGISTRY: Record<string, TableInfo> = {
  // ---- people and access ----
  users: { policy: "data", group: PEOPLE, title: "Users", label: ["name", "email"], volatile: ["session_version", "last_login_at", "last_active_at"] },
  accounts: { policy: "data", group: PEOPLE, title: "Linked sign-in accounts", label: ["provider"], sensitive: ["refresh_token", "access_token", "id_token", "session_state"] },
  credentials: { policy: "data", group: PEOPLE, title: "Local passwords", sensitive: ["password_hash"] },
  totp_secrets: { policy: "data", group: PEOPLE, title: "Two-factor secrets", sensitive: ["secret", "recovery_codes"], volatile: ["last_step"] },
  groups: { policy: "data", group: PEOPLE, title: "Groups", label: ["name"] },
  group_memberships: { policy: "data", group: PEOPLE, title: "Group memberships" },
  group_module_access: { policy: "data", group: PEOPLE, title: "Group access to modules", label: ["module_key", "tier"] },
  api_tokens: { policy: "data", group: PEOPLE, title: "API tokens", label: ["name"], sensitive: ["token_hash"], volatile: ["last_used_at", "last_used_ip"] },
  // The old role model: never read, kept so a restore of an old backup stays consistent.
  roles: { policy: "data", group: PEOPLE, title: "Roles (legacy)", label: ["key"] },
  permissions: { policy: "data", group: PEOPLE, title: "Permissions (legacy)", label: ["key"] },
  role_permissions: { policy: "data", group: PEOPLE, title: "Role permissions (legacy)" },
  group_permissions: { policy: "data", group: PEOPLE, title: "Group permissions (legacy)" },
  user_roles: { policy: "data", group: PEOPLE, title: "User roles (legacy)" },
  auth_tokens: runtime("Invitation and reset tokens", "Short-lived one-time links; they must not come back from the past."),
  sessions: runtime("Sessions", "Sessions are cookies signed with AUTH_SECRET; this table is not used."),
  verificationTokens: runtime("Verification tokens", "Short-lived one-time tokens."),

  // ---- settings ----
  settings: { policy: "data", group: SETTINGS, title: "Settings", label: ["key"] },
  dashboard_layouts: { policy: "data", group: SETTINGS, title: "Dashboard layouts" },
  dashboard_prefs: { policy: "data", group: SETTINGS, title: "Dashboard look preferences" },
  infra_host_layouts: { policy: "data", group: SETTINGS, title: "Host page card arrangements" },
  saved_views: { policy: "data", group: SETTINGS, title: "Saved views", label: ["name"] },
  notification_prefs: { policy: "data", group: SETTINGS, title: "Notification preferences", label: ["kind"] },
  notification_delivery: { policy: "data", group: SETTINGS, title: "Notification delivery (quiet hours, summary)", label: ["user_id"] },
  planning_center_links: { policy: "data", group: SETTINGS, title: "Planning Center links", label: ["pc_email"] },

  // ---- helpdesk ----
  tickets: { policy: "data", group: HELPDESK, title: "Tickets", label: ["number", "title"], volatile: ["response_warned_at", "response_breached_at", "resolution_warned_at", "resolution_breached_at"], sequences: [{ column: "number", sequence: "tickets_number_seq" }] },
  ticket_canned_replies: { policy: "data", group: HELPDESK, title: "Canned replies", label: ["title"] },
  ticket_inbound_log: runtime("Helpdesk mailbox log", "A record of mail already handled; a restore must not make old mail look new or handled."),
  ticket_comments: { policy: "data", group: HELPDESK, title: "Ticket comments", label: ["body"] },
  ticket_categories: { policy: "data", group: HELPDESK, title: "Ticket categories", label: ["name"] },
  ticket_category_assignments: { policy: "data", group: HELPDESK, title: "Ticket category assignments" },

  // ---- wiki ----
  wiki_pages: { policy: "data", group: WIKI, title: "Wiki pages", label: ["title"], volatile: ["review_notified_at"] },
  wiki_templates: { policy: "data", group: WIKI, title: "Wiki templates", label: ["name"] },
  wiki_folders: { policy: "data", group: WIKI, title: "Wiki folders", label: ["name"] },
  wiki_page_acl: { policy: "data", group: WIKI, title: "Wiki page access" },
  wiki_revisions: { policy: "data", group: WIKI, title: "Wiki page history", label: ["title", "summary"] },

  // ---- notes, tags, activity ----
  notes: { policy: "data", group: NOTES, title: "Notes", label: ["title"] },
  tags: { policy: "data", group: NOTES, title: "Tags", label: ["name"] },
  tag_assignments: { policy: "data", group: NOTES, title: "Tag assignments" },
  notifications: { policy: "data", group: NOTES, title: "Notifications", label: ["title"] },
  activity_events: { policy: "data", group: NOTES, title: "Activity feed", label: ["title", "action"] },

  // ---- files ----
  attachments: { policy: "data", group: FILES, title: "Attachments", label: ["filename"] },

  // ---- checklists ----
  checklist_stations: { policy: "data", group: CHECKLISTS, title: "Checklist stations", label: ["name"] },
  checklist_templates: { policy: "data", group: CHECKLISTS, title: "Checklist templates", label: ["name"] },
  checklist_template_tasks: { policy: "data", group: CHECKLISTS, title: "Template tasks", label: ["title"] },
  checklist_services: { policy: "data", group: CHECKLISTS, title: "Recurring services", label: ["name"] },
  checklist_service_positions: { policy: "data", group: CHECKLISTS, title: "Service positions", label: ["position_name"] },
  checklist_service_position_defaults: { policy: "data", group: CHECKLISTS, title: "Default position volunteers" },
  checklist_service_templates: { policy: "data", group: CHECKLISTS, title: "Service templates" },
  checklist_events: { policy: "data", group: CHECKLISTS, title: "Checklist events", label: ["name", "occurrence_date"] },
  checklist_event_tasks: { policy: "data", group: CHECKLISTS, title: "Event tasks", label: ["title"] },
  checklist_event_assignees: { policy: "data", group: CHECKLISTS, title: "Event volunteers", label: ["position_name"] },

  // ---- monitoring ----
  monitors: {
    policy: "data", group: MONITORING, title: "Service monitors", label: ["name"],
    // updated_at too: the probe worker stamps it on every check, so it would show every monitor as "changed".
    volatile: ["status", "last_checked_at", "claimed_until", "last_checked_by", "last_latency_ms", "consecutive_fails", "consecutive_oks", "flapping_since", "updated_at"],
  },
  // The escalation steps already sent are not restored: a restored open incident is judged afresh.
  monitor_incidents: { policy: "data", group: MONITORING, title: "Incidents", label: ["reason", "detail"], volatile: ["escalation_level", "escalated_at"] },
  infra_targets: {
    policy: "data", group: MONITORING, title: "Infrastructure hosts", label: ["name"],
    volatile: ["status", "last_polled_at", "last_error", "last_sample", "alert_state"],
  },
  infra_target_credentials: { policy: "data", group: MONITORING, title: "Infrastructure credentials", sensitive: ["secret_enc", "extra_enc"] },
  infra_entities: {
    policy: "data", group: MONITORING, title: "Infrastructure entities", label: ["name"],
    volatile: ["status", "health", "state", "present", "last_seen_at"],
  },
  infra_update_runs: { policy: "data", group: MONITORING, title: "Update runs", label: ["status"] },
  monitor_checks: rebuilt("Monitor check history"),
  infra_metric_samples: rebuilt("Infrastructure metric samples"),
  infra_metric_rollups: rebuilt("Infrastructure metric rollups"),
  availability_hourly: rebuilt("Hourly availability"),

  // ---- printers, UPS, Cisco, IPAM (the Monitoring menu) ----
  printers: {
    policy: "data", group: PRINTERS, title: "Printers", label: ["name"],
    sensitive: ["snmp_community", "fiery_api_key"],
    volatile: ["last_status", "last_checked_at", "last_error", "supplies", "inputs", "alerts", "fiery_queue_depth"],
  },
  ups_devices: {
    policy: "data", group: MONITORING, title: "UPS devices", label: ["name"], sensitive: ["snmp_community"],
    volatile: ["last_status", "last_checked_at", "last_error", "battery_pct", "runtime_min", "load_pct", "input_voltage", "output_voltage", "battery_state", "output_source"],
  },
  cisco_switches: {
    policy: "data", group: MONITORING, title: "Cisco switches", label: ["hostname"], sensitive: ["password_enc"],
    volatile: ["reachable", "uptime", "last_polled_at", "last_error", "config_drift"],
  },
  cisco_ports: {
    policy: "data", group: MONITORING, title: "Cisco ports", label: ["port_id", "description"],
    volatile: ["neighbor_hostname", "neighbor_ip", "neighbor_port"],
  },
  switch_models: { policy: "data", group: MONITORING, title: "Device profiles (pictures and port layouts)", label: ["name"] },
  cisco_vlans: { policy: "data", group: MONITORING, title: "Cisco VLANs (desired)", label: ["vlan_id", "name"] },
  racks: { policy: "data", group: MONITORING, title: "Cabinets (racks)", label: ["name"] },
  renewals: { policy: "data", group: MONITORING, title: "Renewals", label: ["name", "renews_on"], volatile: ["reminded_for"] },
  locations: { policy: "data", group: ASSETS, title: "Rooms", label: ["name"] },
  assets: { policy: "data", group: ASSETS, title: "Assets", label: ["tag", "name"] },
  asset_checkouts: { policy: "data", group: ASSETS, title: "Asset check-outs", label: ["holder_name", "out_at"], volatile: ["reminded_for"] },

  // ---- livestreams ----
  livestreams: { policy: "data", group: LIVESTREAMS, title: "Livestreams", label: ["name"], sensitive: ["stream_url_enc"] },
  livestream_destinations: {
    policy: "data", group: LIVESTREAMS, title: "Livestream destinations", label: ["platform", "label"], sensitive: ["stream_url_enc"],
    // Everything the checker writes: a restored reading would be stale at once, and an alert marker must not be replayed.
    volatile: [
      "status_checked_at", "sampled_at", "next_sample_at", "claimed_until", "state", "live", "viewers", "live_title", "live_started_at", "source",
      "platform_status", "last_error", "last_sample", "sample_problems", "prev_sample_problems", "offline_streak", "unreachable_streak", "problems",
      "problem_since", "alerted_problem",
    ],
  },
  livestream_pictures: runtime("Livestream pictures", "The latest still of each destination; the next sample makes a new one."),
  livestream_snapshots: runtime("Livestream pictures", "The latest still of each stream; the next sample makes a new one."),
  livestream_checks: runtime("Livestream history", "Readings kept 30 days, written by the checker."),
  // ---- attendance (docs/attendance.md) ----
  attendance_plans: { policy: "data", group: ATTENDANCE, title: "Floor plans and count boxes", label: ["location_id"] },
  attendance_series: { policy: "data", group: ATTENDANCE, title: "Recurring events", label: ["title"] },
  attendance_events: { policy: "data", group: ATTENDANCE, title: "Events", label: ["title", "starts_at"] },
  attendance_counts: { policy: "data", group: ATTENDANCE, title: "Counts", label: ["event_id", "count"] },
  attendance_cameras: {
    policy: "data", group: ATTENDANCE, title: "Cameras", label: ["name"], sensitive: ["source_url_enc"],
    // Everything the reader writes: a restored reading would be stale at once.
    volatile: ["claimed_until", "next_read_at", "last_count", "last_read_at", "last_error", "detections", "people", "seat_change"],
  },
  attendance_camera_pictures: runtime("Camera pictures", "The latest picture of each camera (and its empty-room picture, which is taken again after a restore); the next reading makes a new one."),
  // Under Settings, where the one connection was kept before there could be several.
  propresenters: { policy: "data", group: SETTINGS, title: "ProPresenter computers", label: ["name", "host"], sensitive: ["password_enc"] },
  // ---- signage (docs/signage.md) ----
  // Media rows are always kept; the files themselves only when a backup asks for them ("Include signage media"). A row
  // whose file is gone after a restore shows as "missing" and its items are left out of the screens' playlists.
  signage_folders: { policy: "data", group: SIGNAGE, title: "Signage media folders", label: ["name"] },
  signage_media: { policy: "data", group: SIGNAGE, title: "Signage media", label: ["name"], volatile: ["claimed_until"] },
  signage_playlist_folders: { policy: "data", group: SIGNAGE, title: "Signage playlist folders", label: ["name"] },
  signage_playlists: { policy: "data", group: SIGNAGE, title: "Signage playlists", label: ["name"] },
  signage_playlist_items: { policy: "data", group: SIGNAGE, title: "Signage playlist items", label: ["position"] },
  signage_screens: { policy: "data", group: SIGNAGE, title: "Signage screens", label: ["name"], volatile: ["manifest_dirty_at", "manifest_version", "manifest_compiled_at", "roku_serial"] },
  signage_buildings: { policy: "data", group: SIGNAGE, title: "Floor plan buildings", label: ["name"] },
  signage_floors: { policy: "data", group: SIGNAGE, title: "Floor plan floors (the pictures are attachments and travel with them)", label: ["name"] },
  signage_floor_screens: { policy: "data", group: SIGNAGE, title: "Screens placed on floors" },
  signage_groups: { policy: "data", group: SIGNAGE, title: "Screen groups", label: ["name"] },
  signage_screen_groups: { policy: "data", group: SIGNAGE, title: "Screen group members" },
  signage_access: { policy: "data", group: SIGNAGE, title: "Signage areas groups may change", label: ["target_type"] },
  signage_schedules: { policy: "data", group: SIGNAGE, title: "Signage schedules", label: ["name"] },
  signage_schedule_items: { policy: "data", group: SIGNAGE, title: "Signage schedule items", label: ["target_type"] },
  signage_overrides: { policy: "data", group: SIGNAGE, title: "Signage events (before the merge into schedules)", label: ["name"] },
  signage_power_schedules: { policy: "data", group: SIGNAGE, title: "Signage power schedules", label: ["name"] },
  signage_devices: {
    policy: "data", group: SIGNAGE, title: "Signage devices (Pis)", label: ["name", "ip"],
    // What the poller and sync write: a restored reading would be stale at once, and a restored claim would block the Pi.
    volatile: [
      "host_key_mismatch", "agent_version", "applied_settings_hash", "dashboard_sources", "manifest_version_applied", "manifest_wanted_since", "status",
      "last_seen_at", "last_error", "latest", "identify_code", "identify_until", "offline_alerted", "check_alerted", "claimed_until", "sync_claimed_until", "os_release",
    ],
  },
  signage_discovery_subnets: { policy: "data", group: SIGNAGE, title: "Signage discovery subnets", label: ["cidr"], volatile: ["last_run_at", "last_found"] },
  signage_agent_releases: { policy: "data", group: SIGNAGE, title: "Signage agent releases", label: ["version"] },
  signage_manifests: runtime("Signage manifests", "Compiled from the schedules again after a restore (every screen is marked to compile)."),
  signage_found: runtime("Signage discovery results", "What the last scans saw; the next scan finds them again."),
  signage_setup_runs: runtime("Signage setup runs", "Logs of setup and update runs, kept 90 days."),
  signage_status_samples: runtime("Signage device readings", "Temperature, CPU use and Wi-Fi readings kept 7 days, written by the poller."),
  signage_live_states: runtime("Signage live feed state", "Which TVs are on the live feed and how the last switch went; worked out again from ProPresenter."),
  signage_screenshots: runtime("Signage screenshots", "The latest picture of each screen; the next one replaces it."),
  // ---- load balancers (docs/load-balancers.md) ----
  lb_clusters: { policy: "data", group: MONITORING, title: "Load balancer clusters", label: ["name"], volatile: ["claimed_by", "claimed_until", "applied_at", "applied_state", "drift_summary"] },
  lb_nodes: { policy: "data", group: MONITORING, title: "Load balancer nodes", label: ["name"], sensitive: ["password_enc"], volatile: ["last_check", "degraded"] },
  lb_backends: { policy: "data", group: MONITORING, title: "Load balancer backends", label: ["name"] },
  lb_certificates: {
    policy: "data", group: MONITORING, title: "Load balancer certificates", label: ["names"], sensitive: ["key_enc"],
    volatile: ["status", "last_error", "attempts", "next_attempt_at", "claimed_until", "node_state", "alerted_problem"],
  },
  lb_endpoints: { policy: "data", group: MONITORING, title: "Load balancer endpoints", label: ["domain", "path_prefix"], volatile: ["state", "last_error"] },
  lb_dns_records: { policy: "data", group: MONITORING, title: "Load balancer DNS records", label: ["name"] },
  lb_applies: runtime("Load balancer apply history", "What each apply did, kept 180 days."),
  // ---- service monitoring (templates on infra hosts) ----
  service_templates: { policy: "data", group: MONITORING, title: "Service templates", label: ["key"] },
  service_groups: {
    policy: "data", group: MONITORING, title: "Service groups", label: ["name"],
    // Written by the service-groups job: a restored reading is stale, and alert state must not reopen or replay incidents.
    volatile: ["status", "last_evaluated_at", "last_result", "alert_state"],
  },
  service_logins: { policy: "data", group: MONITORING, title: "Service logins", label: ["name", "username"], sensitive: ["password_enc"] },
  service_instances: {
    policy: "data", group: MONITORING, title: "Monitored services", label: ["name", "template_key"], sensitive: ["secrets_enc"],
    // Everything the poller writes: a restored reading is stale at once, and alert state must not reopen or replay incidents.
    volatile: [
      "status", "last_error", "last_polled_at", "claimed_until", "last_values", "last_states", "members", "members_omitted", "checks",
      "collector_errors", "counters", "alert_state",
    ],
  },
  service_metric_samples: runtime("Service readings", "Readings kept 7 days, written by the poller."),
  service_metric_rollups: runtime("Service reading summaries", "5-minute and hourly summaries rebuilt from the readings."),
  alert_channels: {
    policy: "data",
    group: MONITORING,
    title: "Alert channels",
    label: ["name", "type"],
    sensitive: ["secret"],
    volatile: ["last_sent_at", "last_error", "last_error_at"],
  },
  rack_items: { policy: "data", group: MONITORING, title: "Cabinet items", label: ["label", "start_u"] },
  cisco_config_backups: { policy: "data", group: MONITORING, title: "Cisco configuration backups", label: ["backup_type", "backed_up_at"] },
  cisco_arp_cache: rebuilt("Cisco ARP cache"),
  cisco_mac_table: rebuilt("Cisco MAC tables"),
  cisco_neighbors: rebuilt("Cisco neighbors"),
  cisco_port_live_state: rebuilt("Cisco live port state"),
  cisco_vlan_db: rebuilt("Cisco VLAN database"),
  cisco_drift_events: rebuilt("Cisco drift events"),
  ipam_subnets: {
    policy: "data", group: MONITORING, title: "IPAM subnets", label: ["cidr", "label"],
    volatile: ["last_scan_started_at", "last_scan_finished_at", "last_error", "host_count", "alive_count"],
  },
  ipam_hosts: {
    policy: "data", group: MONITORING, title: "IPAM hosts", label: ["ip_address", "dns_name"],
    volatile: ["is_up", "responded_via", "open_ports", "last_seen_at", "last_scan_at", "hostname", "netbios_name", "unifi_name"],
  },
  unifi_device_acks: { policy: "data", group: MONITORING, title: "Acknowledged UniFi devices", label: ["device_name", "mac"] },
  unifi_device_views: { policy: "data", group: MONITORING, title: "UniFi device pictures", label: ["mac"] },
  dns_managed_records: { policy: "skip", group: MONITORING, title: "DNS sync ledger", reason: "Rebuilt on every DNS sync; the records themselves live in Technitium." },
  dns_sync_runs: { policy: "skip", group: MONITORING, title: "DNS sync runs", reason: "A history of background runs." },

  // ---- never rewound ----
  user_sessions: runtime("Browser sessions", "Signed-in browsers of this moment; a restore must not bring a signed-out session back."),
  audit_log: { policy: "skip", group: OTHER, title: "Audit log", reason: "A record of what happened; a restore must not rewrite it." },
  mail_outbox: runtime("Outgoing mail queue", "Mail waiting to be sent must not be lost or re-sent by a restore."),
  job_state: runtime("Background job state", "Per-cluster runtime state."),
  nav_alert_dismissals: runtime("Dismissed menu alerts", "Per-person view state; a restore must not rewind it, and a dismissal ends when its problem does."),
  notification_held: runtime("Held email", "Email waiting for quiet hours to end or the daily summary; a restore must not send old news."),
  assistant_conversations: runtime("Assistant conversations", "Private to each person and kept only for a few weeks; a restore must not bring back conversations people deleted."),
  assistant_messages: runtime("Assistant messages", "Part of the conversations (see above)."),
  assistant_usage_daily: runtime("Assistant usage", "Counters for the budget and the limits of this moment."),
  assistant_answers: runtime("Assistant answer figures", "Timings and outcomes for the usage page; no text and no person, and a restore must not rewrite them."),
  alert_outbox: runtime("Alert outbox", "Alerts waiting to be sent, and a week of sent ones; a restore must not send old alerts again."),
  push_subscriptions: runtime("Push subscriptions", "Browser push credentials of this moment; a restore must not bring back devices that have since been removed. People turn push on again."),
  cluster_nodes: runtime("Cluster nodes", "Which nodes are running right now."),
  upgrade_agents: runtime("Upgrade services", "What each node's updater sees right now."),
  upgrade_rollouts: runtime("Upgrades", "History of this installation's upgrades; a restore must never bring back a pending request."),
  upgrade_steps: runtime("Upgrade steps", "The log of each upgrade, with its rollout."),
  cluster_leases: runtime("Cluster leases", "Who holds which lease right now."),
  realtime_events: runtime("Realtime events", "Transient messages between nodes."),
  realtime_presence: runtime("Realtime presence", "Who is connected right now."),
  live_snapshots: runtime("Live snapshots", "The latest copy of polled data."),
  live_search_docs: runtime("Live search documents", "Rebuilt by the pollers."),
  rate_limit_buckets: runtime("Rate limit counters", "Transient counters."),
  backups: runtime("Backups", "The list of backups must survive restoring one of them."),
  backup_schedules: runtime("Backup schedules", "Schedules are configuration of the backup system itself."),
  backup_operations: runtime("Backup operations", "The progress of the restore that is running."),
};

export function tableInfo(name: string): TableInfo {
  const info = TABLE_REGISTRY[name];
  if (!info) throw new Error(`table ${name} has no entry in the backup registry (apps/api/src/backup/table-registry.ts)`);
  return info;
}

export function isBackedUp(name: string): boolean {
  return TABLE_REGISTRY[name]?.policy === "data";
}

// ---------------------------------------------------------------------------------------------
// Sections: what a person can choose to restore
// ---------------------------------------------------------------------------------------------

/** A section a restore can be limited to: the registry's `group`, for the tables a backup saves. */
export interface RestoreSection {
  key: string;
  title: string;
  /** What is in it, in a sentence. */
  description: string;
  /** Titles of the tables in it, for showing exactly what choosing it covers. */
  tables: string[];
  /** Choosing it also covers the uploaded files (the object store), not just rows. */
  hasFiles: boolean;
}

const SECTION_ORDER = [PEOPLE, SETTINGS, HELPDESK, WIKI, NOTES, CHECKLISTS, MONITORING, PRINTERS, ASSETS, LIVESTREAMS, ATTENDANCE, SIGNAGE, FILES];

const SECTION_BLURBS: Record<string, string> = {
  [PEOPLE]: "Users, groups and who can do what, sign-in links, passwords, two-factor secrets and API tokens.",
  [SETTINGS]: "Site settings, ProPresenter computers, dashboard layouts, saved views, notification preferences and Planning Center links.",
  [HELPDESK]: "Tickets, their comments and categories.",
  [WIKI]: "Wiki pages, folders, who may see them and each page's history.",
  [NOTES]: "Notes, tags, notifications and the activity feed.",
  [CHECKLISTS]: "Checklist stations and templates, recurring services, events, tasks and volunteers.",
  [MONITORING]: "Everything under the Monitoring menu: service monitors and incidents, infrastructure hosts, UPS devices, Cisco switches and ports, IPAM subnets and hosts, UniFi acknowledgements.",
  [PRINTERS]: "Printers and their SNMP settings.",
  [ASSETS]: "Rooms, the equipment inventory and who has had each item.",
  [LIVESTREAMS]: "The livestreams that are checked and how (their readings, pictures and history are not kept).",
  [ATTENDANCE]: "Floor plans and their count boxes, events and recurring series, every number counted, and the cameras (not their latest pictures).",
  [SIGNAGE]: "TV screens, screen groups, media records, playlists, schedules, power times, discovery subnets and the Pis (the media files themselves only when the backup includes them).",
  [FILES]: "Uploaded files (attachments, note images, wiki uploads): their records and the files themselves.",
};

/** The key a section goes by in requests and reports (the same one the comparison report uses). */
export function sectionKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z]+/g, "-");
}

/** The sections a restore can be limited to, in the order a person expects. */
export function restoreSections(): RestoreSection[] {
  return SECTION_ORDER.map((title) => ({
    key: sectionKey(title),
    title,
    description: SECTION_BLURBS[title] ?? "",
    tables: Object.entries(TABLE_REGISTRY)
      .filter(([, i]) => i.policy === "data" && i.group === title)
      .map(([, i]) => i.title)
      .sort((a, b) => a.localeCompare(b)),
    hasFiles: title === FILES,
  }));
}

/** The title of the section a key names, or undefined. */
export function sectionTitle(key: string): string | undefined {
  return SECTION_ORDER.find((t) => sectionKey(t) === key);
}

/** The names of the tables a backup saves that are in these sections. */
export function tablesInSections(keys: string[]): Set<string> {
  const titles = new Set(keys.map(sectionTitle).filter((t): t is string => t !== undefined));
  return new Set(
    Object.entries(TABLE_REGISTRY)
      .filter(([, i]) => i.policy === "data" && titles.has(i.group))
      .map(([name]) => name),
  );
}
