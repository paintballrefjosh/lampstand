import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Db } from "../db/db.module";
import * as s from "../db/schema";
import { presentValue } from "../settings/present-value";

/**
 * What a change replaced. An action listed in AUDITED_STATE has its thing read from the database just before the handler
 * runs and again right after it; `describeChange` turns the two into the audit row's `before` and `after`. Reading the
 * rows (rather than trusting the route's answer) is what makes the two sides comparable. Credentials are hidden by the
 * audit writer (`scrubSnapshot`), like in every other snapshot.
 *
 * Every audited PUT, PATCH and DELETE is in AUDITED_STATE or in NO_STATE with the reason (`audit-state.test.ts`).
 */
export type AuditRow = Record<string, unknown>;

export interface StateContext {
  params: Record<string, string>;
  body: unknown;
  userId: string | null;
  /** A setting's value in the clear, for telling whether it changed. */
  setting: (key: string) => Promise<unknown>;
}

export interface StateReader {
  load: (db: Db, ctx: StateContext) => Promise<AuditRow | null>;
  /** The id for the audit row when the route's answer does not carry one. */
  id: (params: Record<string, string>, userId: string | null) => string | null;
  /** Applied after the two sides are compared: what may be stored of them. */
  present?: (row: AuditRow) => AuditRow;
}

/** Columns the system writes by itself: they would show up as changes nobody made. */
const MACHINE_COLUMN = /^(updatedAt|last[A-Z].*|claimed(By|Until)|.*ClaimedUntil)$/;
/** Longer text or lists are cut: a wiki page's full text is in its revisions. */
const MAX_TEXT = 10_000;
const MAX_JSON = 20_000;

export function snapshotRow(row: AuditRow): AuditRow {
  const out: AuditRow = {};
  for (const [k, v] of Object.entries(row)) if (!MACHINE_COLUMN.test(k)) out[k] = v;
  return out;
}

function cap(v: unknown): unknown {
  if (typeof v === "string") return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}... [${v.length - MAX_TEXT} more characters]` : v;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const size = JSON.stringify(v).length;
    if (size > MAX_JSON) return `[too large to keep: ${size} characters]`;
  }
  return v;
}
const capRow = (row: AuditRow): AuditRow => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cap(v)]));
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The two sides of an audit row. An edit keeps the OLD value of only the fields that changed, and the whole thing as it is
 * now; something removed keeps the whole old thing; something new has no `before`. Null when nothing it knows of changed
 * (the caller then stores the route's answer, as for any other route).
 */
export function describeChange(
  before: AuditRow | null,
  after: AuditRow | null,
  present: (row: AuditRow) => AuditRow = (r) => r,
): { before: AuditRow | null; after: AuditRow | null } | null {
  if (!before && !after) return null;
  if (!before) return { before: null, after: capRow(present(snapshotRow(after!))) };
  const old = snapshotRow(before);
  if (!after) return { before: capRow(present(old)), after: null };
  const now = snapshotRow(after);
  const changed = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((k) => !same(old[k], now[k]));
  if (changed.length === 0) return null;
  const shown = present(old);
  return { before: capRow(Object.fromEntries(changed.map((k) => [k, shown[k] ?? null]))), after: capRow(present(now)) };
}

type AnyTable = PgTable & Record<string, unknown>;
interface Child {
  as: string;
  table: PgTable;
  fk: PgColumn;
}

async function rowsOf(db: Db, table: PgTable, where: SQL | undefined): Promise<AuditRow[]> {
  return (await db.select().from(table as AnyTable).where(where)) as AuditRow[];
}

/** One row by its key, with the rows that belong to it (they are replaced as a set, so their own ids mean nothing). */
function row(table: PgTable, column: PgColumn, param = "id", ...children: Child[]): StateReader {
  return {
    id: (p) => p[param] ?? null,
    load: async (db, c) => {
      const id = c.params[param];
      if (!id) return null;
      const [[found], ...lists] = await Promise.all([
        rowsOf(db, table, eq(column, id)),
        ...children.map((ch) => rowsOf(db, ch.table, eq(ch.fk, id))),
      ]);
      if (!found) return null;
      const out: AuditRow = { ...found };
      children.forEach((ch, i) => (out[ch.as] = (lists[i] ?? []).map((r) => childRow(r, id)).sort(byText)));
      return out;
    },
  };
}
function childRow(r: AuditRow, parentId: string): AuditRow {
  return Object.fromEntries(
    Object.entries(snapshotRow(r)).filter(([k, v]) => k !== "id" && k !== "createdAt" && v !== parentId),
  );
}
const byText = (a: unknown, b: unknown) => {
  const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
  return x < y ? -1 : x > y ? 1 : 0;
};

function userReader(id: StateReader["id"]): StateReader {
  return {
    id,
    load: async (db, c) => {
      const userId = id(c.params, c.userId);
      if (!userId) return null;
      const [[found], inGroups] = await Promise.all([
        rowsOf(db, s.users, eq(s.users.id, userId)),
        db
          .select({ name: s.groups.name })
          .from(s.groupMemberships)
          .innerJoin(s.groups, eq(s.groups.id, s.groupMemberships.groupId))
          .where(eq(s.groupMemberships.userId, userId)),
      ]);
      return found ? { ...found, groups: inGroups.map((g) => g.name).sort() } : null;
    },
  };
}
const user = userReader((p) => p.id ?? null);
const self = userReader((_p, userId) => userId);

const group: StateReader = {
  id: (p) => p.id ?? null,
  load: async (db, c) => {
    const id = c.params.id;
    if (!id) return null;
    const [[found], access] = await Promise.all([
      rowsOf(db, s.groups, eq(s.groups.id, id)),
      db.select({ module: s.groupModuleAccess.moduleKey, tier: s.groupModuleAccess.tier }).from(s.groupModuleAccess).where(eq(s.groupModuleAccess.groupId, id)),
    ]);
    return found ? { ...found, access: access.map((a) => `${a.module}: ${a.tier}`).sort() } : null;
  },
};

/** One person's place in one group (a whole group's list would be long, and only one line of it changes). */
const membership: StateReader = {
  id: (p) => p.id ?? null,
  load: async (db, c) => {
    const groupId = c.params.id;
    const userId = c.params.userId ?? (c.body as { userId?: unknown } | null)?.userId;
    if (!groupId || typeof userId !== "string") return null;
    const [[g], [u], [m]] = await Promise.all([
      db.select({ name: s.groups.name }).from(s.groups).where(eq(s.groups.id, groupId)),
      db.select({ email: s.users.email }).from(s.users).where(eq(s.users.id, userId)),
      db
        .select({ userId: s.groupMemberships.userId })
        .from(s.groupMemberships)
        .where(and(eq(s.groupMemberships.groupId, groupId), eq(s.groupMemberships.userId, userId))),
    ]);
    return { group: g?.name ?? null, person: u?.email ?? null, member: !!m };
  },
};

const wikiPage: StateReader = {
  id: (p) => p.id ?? null,
  load: async (db, c) => {
    const id = c.params.id;
    if (!id) return null;
    const [[found], acl] = await Promise.all([
      rowsOf(db, s.wikiPages, eq(s.wikiPages.id, id)),
      db
        .select({ name: s.groups.name, canEdit: s.wikiPageAcl.canEdit })
        .from(s.wikiPageAcl)
        .innerJoin(s.groups, eq(s.groups.id, s.wikiPageAcl.groupId))
        .where(eq(s.wikiPageAcl.pageId, id)),
    ]);
    return found ? { ...found, access: acl.map((a) => `${a.name}: ${a.canEdit ? "edit" : "read"}`).sort() } : null;
  },
};

const ticketCategories: StateReader = {
  id: (p) => p.ticketId ?? null,
  load: async (db, c) => {
    const id = c.params.ticketId;
    if (!id) return null;
    const rows = await db
      .select({ name: s.ticketCategories.name })
      .from(s.ticketCategoryAssignments)
      .innerJoin(s.ticketCategories, eq(s.ticketCategories.id, s.ticketCategoryAssignments.categoryId))
      .where(eq(s.ticketCategoryAssignments.ticketId, id));
    return { categories: rows.map((r) => r.name).sort() };
  },
};

const setting: StateReader = {
  id: (p) => p.key ?? null,
  load: async (_db, c) => {
    const key = c.params.key;
    return key ? { key, value: (await c.setting(key)) ?? null } : null;
  },
  // A secret's value never leaves this comparison; "********" says that there is one.
  present: (r) => ({ ...r, value: presentValue(String(r.key), r.value) }),
};

const ciscoVlan: StateReader = {
  id: (p) => p.vlanId ?? null,
  load: async (db, c) => {
    const vlanId = Number(c.params.vlanId);
    if (!Number.isInteger(vlanId)) return null;
    const rows = await db.select({ name: s.ciscoVlans.name, switchId: s.ciscoVlans.switchId }).from(s.ciscoVlans).where(eq(s.ciscoVlans.vlanId, vlanId));
    if (rows.length === 0) return null;
    const hosts = await db.select({ id: s.ciscoSwitches.id, hostname: s.ciscoSwitches.hostname }).from(s.ciscoSwitches).where(inArray(s.ciscoSwitches.id, rows.map((r) => r.switchId)));
    const name = new Map(hosts.map((h) => [h.id, h.hostname]));
    return { vlanId, switches: rows.map((r) => `${name.get(r.switchId) ?? r.switchId}: ${r.name}`).sort() };
  },
};

const signageAccess: StateReader = {
  id: (p) => p.groupId ?? null,
  load: async (db, c) => {
    const id = c.params.groupId;
    if (!id) return null;
    const rows = await rowsOf(db, s.signageAccess, eq(s.signageAccess.groupId, id));
    return { targets: rows.map((r) => `${String(r.targetType)}: ${String(r.targetId ?? "all")}`).sort() };
  },
};

/** The same reader for several actions of one resource. */
const each = (prefix: string, verbs: string[], reader: StateReader) => verbs.map((v) => [`${prefix}.${v}`, reader] as const);
const EDITS = ["update", "delete"];

export const AUDITED_STATE: ReadonlyMap<string, StateReader> = new Map<string, StateReader>([
  ...each("alert_channel", EDITS, row(s.alertChannels, s.alertChannels.id)),
  ...each("asset", [...EDITS, "due", "checkout", "return"], row(s.assets, s.assets.id, "id", { as: "checkouts", table: s.assetCheckouts, fk: s.assetCheckouts.assetId })),
  ...each("attendance.camera", EDITS, row(s.attendanceCameras, s.attendanceCameras.id)),
  ...each("attendance.event", EDITS, row(s.attendanceEvents, s.attendanceEvents.id)),
  ...each("attendance.plan", ["save", "image_remove"], row(s.attendancePlans, s.attendancePlans.locationId, "locationId")),
  ...each("attendance.series", EDITS, row(s.attendanceSeries, s.attendanceSeries.id)),
  ...each("backup", ["rename", "delete"], row(s.backups, s.backups.id)),
  ...each("backup_schedule", EDITS, row(s.backupSchedules, s.backupSchedules.id)),
  ...each("checklist.event", EDITS, row(s.checklistEvents, s.checklistEvents.id)),
  ["checklist.event.task.update", row(s.checklistEventTasks, s.checklistEventTasks.id, "taskId")],
  ["checklist.event.assignee.remove", row(s.checklistEventAssignees, s.checklistEventAssignees.id, "assigneeId")],
  ...each(
    "checklist.service",
    EDITS,
    row(
      s.checklistServices,
      s.checklistServices.id,
      "id",
      { as: "templates", table: s.checklistServiceTemplates, fk: s.checklistServiceTemplates.serviceId },
      { as: "positions", table: s.checklistServicePositions, fk: s.checklistServicePositions.serviceId },
    ),
  ),
  ...each("checklist.station", EDITS, row(s.checklistStations, s.checklistStations.id)),
  ...each("checklist.template", EDITS, row(s.checklistTemplates, s.checklistTemplates.id)),
  ...each("checklist.template.task", EDITS, row(s.checklistTemplateTasks, s.checklistTemplateTasks.id, "taskId")),
  ...each("cisco.port", EDITS, row(s.ciscoPorts, s.ciscoPorts.id, "portRowId")),
  ...each("cisco.switch", [...EDITS, "view", "stack_member", "reset_host_key"], row(s.ciscoSwitches, s.ciscoSwitches.id)),
  ...each("cisco.vlan", ["set", "delete"], ciscoVlan),
  ...each("group", [...EDITS, "setModuleAccess"], group),
  ...each("group", ["addMember", "removeMember"], membership),
  ...each("infra.target", EDITS, row(s.infraTargets, s.infraTargets.id)),
  ["ipam.host.update", row(s.ipamHosts, s.ipamHosts.id)],
  ...each("ipam.subnet", EDITS, row(s.ipamSubnets, s.ipamSubnets.id)),
  ...each("livestream", EDITS, row(s.livestreams, s.livestreams.id, "id", { as: "destinations", table: s.livestreamDestinations, fk: s.livestreamDestinations.livestreamId })),
  ...each("loadbalancers.backend", EDITS, row(s.lbBackends, s.lbBackends.id, "backendId")),
  ["loadbalancers.certificate.delete", row(s.lbCertificates, s.lbCertificates.id, "certId")],
  ...each("loadbalancers.cluster", EDITS, row(s.lbClusters, s.lbClusters.id)),
  ["loadbalancers.dns.delete", row(s.lbDnsRecords, s.lbDnsRecords.id, "recordId")],
  ...each("loadbalancers.endpoint", EDITS, row(s.lbEndpoints, s.lbEndpoints.id, "endpointId")),
  ...each("loadbalancers.node", EDITS, row(s.lbNodes, s.lbNodes.id, "nodeId")),
  ...each("location", EDITS, row(s.locations, s.locations.id)),
  ...each("monitor", EDITS, row(s.monitors, s.monitors.id)),
  ...each("printer", EDITS, row(s.printers, s.printers.id)),
  ...each("propresenter", EDITS, row(s.propresenters, s.propresenters.id)),
  ...each("rack", EDITS, row(s.racks, s.racks.id)),
  ...each("rack.item", ["update", "remove"], row(s.rackItems, s.rackItems.id, "itemId")),
  ...each("renewal", EDITS, row(s.renewals, s.renewals.id)),
  ...each("saved_view", EDITS, row(s.savedViews, s.savedViews.id)),
  ...each("service.group", EDITS, row(s.serviceGroups, s.serviceGroups.id)),
  ...each("service.instance", EDITS, row(s.serviceInstances, s.serviceInstances.id)),
  ...each("service.login", EDITS, row(s.serviceLogins, s.serviceLogins.id)),
  ...each("service.template", ["save", "delete"], row(s.serviceTemplates, s.serviceTemplates.key, "key")),
  ...each("setting", ["set", "delete"], setting),
  ["signage.access.set", signageAccess],
  ...each("signage.device", EDITS, row(s.signageDevices, s.signageDevices.id)),
  ...each("signage.discovery.subnet", EDITS, row(s.signageDiscoverySubnets, s.signageDiscoverySubnets.id)),
  ...each("signage.floorplan", ["building_rename", "building_delete"], row(s.signageBuildings, s.signageBuildings.id)),
  ...each(
    "signage.floorplan",
    ["floor_update", "floor_delete", "place", "image_remove"],
    row(s.signageFloors, s.signageFloors.id, "id", { as: "screens", table: s.signageFloorScreens, fk: s.signageFloorScreens.floorId }),
  ),
  ...each("signage.folder", EDITS, row(s.signageFolders, s.signageFolders.id)),
  ...each("signage.group", EDITS, row(s.signageGroups, s.signageGroups.id, "id", { as: "screens", table: s.signageScreenGroups, fk: s.signageScreenGroups.groupId })),
  ...each("signage.media", EDITS, row(s.signageMedia, s.signageMedia.id)),
  ...each("signage.playlist", EDITS, row(s.signagePlaylists, s.signagePlaylists.id, "id", { as: "items", table: s.signagePlaylistItems, fk: s.signagePlaylistItems.playlistId })),
  ...each("signage.playlist_folder", EDITS, row(s.signagePlaylistFolders, s.signagePlaylistFolders.id)),
  ...each("signage.power", EDITS, row(s.signagePowerSchedules, s.signagePowerSchedules.id)),
  ...each("signage.schedule", EDITS, row(s.signageSchedules, s.signageSchedules.id, "id", { as: "items", table: s.signageScheduleItems, fk: s.signageScheduleItems.scheduleId })),
  ...each("signage.screen", EDITS, row(s.signageScreens, s.signageScreens.id, "id", { as: "groups", table: s.signageScreenGroups, fk: s.signageScreenGroups.screenId })),
  ...each("switch_model", [...EDITS, "image.delete"], row(s.switchModels, s.switchModels.id)),
  ...each("tag", EDITS, row(s.tags, s.tags.id)),
  ...each("ticket", EDITS, row(s.tickets, s.tickets.id)),
  ...each("ticket.canned_reply", EDITS, row(s.ticketCannedReplies, s.ticketCannedReplies.id)),
  ["ticket.comment.delete", row(s.ticketComments, s.ticketComments.id, "cid")],
  ...each("ticket_category", EDITS, row(s.ticketCategories, s.ticketCategories.id)),
  ["ticket_category.assign", ticketCategories],
  ["unifi.device.unack", row(s.unifiDeviceAcks, s.unifiDeviceAcks.mac, "mac")],
  ["unifi.device.view", row(s.unifiDeviceViews, s.unifiDeviceViews.mac, "mac")],
  ...each("ups", EDITS, row(s.upsDevices, s.upsDevices.id)),
  ...each("user", [...EDITS, "setGroups", "approve", "reject", "restore", "hardDelete", "adminResetTotp"], user),
  ["user.profile.update", self],
  ...each("wiki", [...EDITS, "archive", "unarchive", "review", "revert"], wikiPage),
  ...each("wiki.template", EDITS, row(s.wikiTemplates, s.wikiTemplates.id)),
  ...each("wiki_folder", EDITS, row(s.wikiFolders, s.wikiFolders.id)),
]);

const PRIVATE = "private to its owner: the audit log is no place for more of it";
const NAMED = "the row names what was removed; there was nothing else to keep";

/** Audited edits and removals that deliberately have no `before`. */
export const NO_STATE: Readonly<Record<string, string>> = {
  "note.update": PRIVATE,
  "note.delete": PRIVATE,
  "note.attachment.delete": PRIVATE,
  "assistant.conversation.delete": PRIVATE,
  "dashboard.prefs.update": "a person's own display choice",
  "user.notificationPrefs.update": "a person's own display choice",
  "user.notificationDelivery.update": "a person's own display choice",
  "user.push.unsubscribe": NAMED,
  "user.session.revoke": NAMED,
  "user.identity.unlink": NAMED,
  "planning_center.unlink.self": NAMED,
  "planning_center.unlink.admin": NAMED,
  "api_token.revoke": "the answer is the token's own row",
  "assistant.action.decide": "the answer says what was decided",
  "attendance.camera.reference_remove": "a picture",
  "cisco.backup.delete": "a switch configuration's text",
  "cluster.node.forget": NAMED,
  "dns.record.update": "the record lives on the DNS server; the request, kept as `after`, names the old and the new",
  "dns.record.delete": "the record lives on the DNS server; the request, kept as `after`, names it",
  "loadbalancers.settings.update": "several settings at once; the answer lists them all",
  "ticket.attachment.delete": NAMED,
  "wiki.attachment.delete": NAMED,
  "unifi.voucher.revoke": "the voucher lives on the UniFi controller",
};
