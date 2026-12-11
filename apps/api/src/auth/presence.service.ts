import { Inject, Injectable } from "@nestjs/common";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { DB, type Db } from "../db/db.module";
import { users } from "../db/schema";

/** Someone counts as online while their last sign of use is this recent. */
export const ONLINE_WINDOW_MS = 15 * 60_000;
/** `last_active_at` is written at most this often per person and node. */
const WRITE_EVERY_MS = 60_000;

/**
 * Who is using the site. The web page sends a heartbeat only while its person is interacting with it (a press,
 * a key, a scroll: an open tab nobody touches does not count, and neither do API tokens or background polling),
 * so "online" means "used the site in the last 15 minutes". One write per person per minute per node; the count
 * is read from the database, so every node gives the same answer.
 */
@Injectable()
export class PresenceService {
  private readonly written = new Map<string, number>();

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Note that this person is active now. Never throws: a failed write only means the count lags. */
  async markActive(userId: string, now: number = Date.now()): Promise<void> {
    const last = this.written.get(userId);
    if (last !== undefined && now - last < WRITE_EVERY_MS) return;
    this.written.set(userId, now);
    if (this.written.size > 2000) {
      for (const [k, at] of this.written) if (now - at > WRITE_EVERY_MS) this.written.delete(k);
    }
    try {
      await this.db.update(users).set({ lastActiveAt: new Date(now) }).where(eq(users.id, userId));
    } catch {
      this.written.delete(userId);
    }
  }

  /** Accounts that can sign in and were active within the window. */
  async onlineCount(now: number = Date.now()): Promise<number> {
    const since = new Date(now - ONLINE_WINDOW_MS);
    const [row] = await this.db
      .select({ n: sql<number>`count(*)` })
      .from(users)
      .where(and(gt(users.lastActiveAt, since), isNull(users.deletedAt), eq(users.isActive, true)));
    return Number(row?.n ?? 0);
  }
}
