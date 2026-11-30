import { ConflictException } from "@nestjs/common";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "../../db/db.module";
import { lbClusters } from "../../db/schema";

/**
 * One change at a time per cluster, across all API nodes: apply, certificate issue and deployment, server state and
 * adoption run inside this lease. It matters for HTTP validation too: a reload during it can lose the challenge entry.
 */
export const LB_LEASE_MS = 90_000;

export class ClusterBusyError extends ConflictException {
  constructor() {
    super("Another change is running on this cluster. Try again when it has finished.");
  }
}

export interface ClusterLease {
  /** False once the lease could not be renewed: stop before the next change to a node. */
  held(): boolean;
}

export async function withClusterLease<T>(db: Db, clusterId: string, fn: (lease: ClusterLease) => Promise<T>, ttlMs = LB_LEASE_MS): Promise<T> {
  const owner = randomUUID();
  const until = () => new Date(Date.now() + ttlMs);
  const taken = await db
    .update(lbClusters)
    .set({ claimedBy: owner, claimedUntil: until() })
    .where(and(eq(lbClusters.id, clusterId), or(isNull(lbClusters.claimedUntil), lt(lbClusters.claimedUntil, new Date()))))
    .returning({ id: lbClusters.id });
  if (taken.length === 0) throw new ClusterBusyError();

  let held = true;
  const renew = setInterval(() => {
    void db
      .update(lbClusters)
      .set({ claimedUntil: until() })
      .where(and(eq(lbClusters.id, clusterId), eq(lbClusters.claimedBy, owner)))
      .returning({ id: lbClusters.id })
      .then((rows) => {
        if (rows.length === 0) held = false;
      })
      .catch(() => {
        held = false;
      });
  }, ttlMs / 3);
  try {
    return await fn({ held: () => held });
  } finally {
    clearInterval(renew);
    await db
      .update(lbClusters)
      .set({ claimedBy: null, claimedUntil: null })
      .where(and(eq(lbClusters.id, clusterId), eq(lbClusters.claimedBy, owner)));
  }
}
