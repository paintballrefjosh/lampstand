import { ConflictException } from "@nestjs/common";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DEFAULT_GROUPS } from "@lampstand/shared";
import { classifyDbError, withRetry } from "@lampstand/shared/db";
import type { Db } from "../db/db.module";
import { groupMemberships, groups, users } from "../db/schema";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** `fn` in one transaction, run again from the start when the database rolled it back over a conflict with another one. */
export function inTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withRetry(() => db.transaction(fn), (err) => classifyDbError(err) === "rolled-back");
}

/**
 * Make a change that may take administrator rights from `userId` (groups, disable, delete), and undo it if nobody who can
 * administer the site would be left: approved, enabled, not deleted, in the admin group. The admin group's row is locked first,
 * so two admins removing each other at the same moment cannot both succeed.
 */
export async function keepingAnAdmin<T>(db: Db, userId: string, change: (tx: Tx) => Promise<T>): Promise<T> {
  return inTransaction(db, async (tx) => {
    const [admin] = await tx.select({ id: groups.id }).from(groups).where(eq(groups.name, DEFAULT_GROUPS.ADMIN)).for("update");
    const admins = async (only?: string) => {
      if (!admin) return 0;
      const [row] = await tx
        .select({ n: sql<number>`count(*)` })
        .from(groupMemberships)
        .innerJoin(users, eq(users.id, groupMemberships.userId))
        .where(
          and(
            eq(groupMemberships.groupId, admin.id),
            eq(users.isActive, true),
            isNull(users.deletedAt),
            eq(users.approvalStatus, "approved"),
            only ? eq(users.id, only) : undefined,
          ),
        );
      return Number(row?.n ?? 0);
    };
    const wasAdmin = (await admins(userId)) > 0;
    const out = await change(tx);
    if (wasAdmin && (await admins()) === 0) {
      throw new ConflictException("This is the only administrator who can sign in. Give someone else the admin group first.");
    }
    return out;
  });
}
