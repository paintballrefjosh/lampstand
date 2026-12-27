import { z } from "zod";

export const auditEntrySchema = z.object({
  id: z.string().uuid(),
  actorUserId: z.string().uuid().nullable(),
  actorEmail: z.string().email().nullable(),
  action: z.string().min(1).max(64), // e.g. "user.create", "role.update"
  resourceType: z.string().min(1).max(64),
  resourceId: z.string().nullable(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  // Set when the change was made with an API token; the name is for display.
  apiTokenId: z.string().uuid().nullable().optional(),
  apiTokenName: z.string().nullable().optional(),
  ts: z.string().datetime(),
});

export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const auditListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(500).default(50),
  cursor: z.string().datetime().optional(),
  /** How many of the newest to skip (paging). */
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  actorUserId: z.string().uuid().optional(),
  resourceType: z.string().optional(),
  action: z.string().optional(),
  // Inclusive lower-bound / exclusive upper-bound on `ts`. `from`/`to` are
  // accepted as either full datetime strings or YYYY-MM-DD (we treat YYYY-MM-DD
  // as midnight UTC for the UI date-picker case).
  from: z.string().min(8).max(40).optional(),
  to: z.string().min(8).max(40).optional(),
});

/** The CSV export: the same filters, more rows. */
export const AUDIT_EXPORT_MAX = 10_000;
export const auditExportQuerySchema = auditListQuerySchema.extend({
  limit: z.coerce.number().int().positive().max(AUDIT_EXPORT_MAX).default(AUDIT_EXPORT_MAX),
});

export type AuditListQuery = z.infer<typeof auditListQuerySchema>;
