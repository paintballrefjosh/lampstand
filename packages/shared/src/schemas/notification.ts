import { z } from "zod";

/**
 * Catalog of in-app notification kinds. The string is also what we filter
 * on for per-kind preferences (Phase 1.7.1). Adding a new kind here is the
 * contract for backend code that emits one + frontend that wants to render
 * it specially.
 */
export const NOTIFICATION_KINDS = [
  "ticket.assigned",
  "ticket.status_changed",
  "ticket.comment",
  "ticket.sla_warning",
  "ticket.sla_breached",
  "wiki.updated",
  "wiki.review_due",
  "monitor.incident.opened",
  "monitor.incident.resolved",
  "monitor.incident.escalated",
  "monitor.flapping",
  "infra.update_run",
  "mention",
  "checklist.assigned",
  "user.approval_pending",
  "cisco.device_offline",
  "cisco.port_change",
  "cisco.config_change",
  "cisco.uptime_change",
  "unifi.device_offline",
  "dns.primary_unreachable",
  "backup.failed",
  "cluster.node_down",
  "asset.overdue",
  "livestream.problem",
  "signage.device_offline",
  "signage.screen_check",
  "signage.pi_found",
  "signage.live_failed",
  "assistant.budget",
  "assistant.provider_down",
  "loadbalancers.certificate",
  "loadbalancer.drift",
  "system.update_available",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Kinds that are off (no in-app row, no email) until a person turns them on in their preferences. */
const OFF_BY_DEFAULT: ReadonlySet<string> = new Set(["infra.update_run"]);

/** Channels used when a person has no saved choice for a kind. Push is always opt-in. */
export function defaultChannelsFor(kind: string): string[] {
  return OFF_BY_DEFAULT.has(kind) ? [] : ["in_app", "email"];
}

/** OAuth account approval states stored in users.approval_status. */
export const APPROVAL_STATUSES = ["approved", "pending"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const notificationSchema = z.object({
  id: z.string().uuid(),
  recipientUserId: z.string().uuid(),
  kind: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  body: z.string().max(2000),
  link: z.string().max(2000).nullable(),
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationListQuerySchema = z.object({
  unread: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => (typeof v === "boolean" ? v : v === "true"))
    .optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
});
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;
