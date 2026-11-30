import type { LbServerStateInput } from "@lampstand/shared";
import type { DataplaneClient } from "../dataplane/dataplane-client";

export interface ServerStateOutcome {
  ok: boolean;
  error: string | null;
}

/**
 * Sets one server's runtime state on one node (ready, drain or maint). Only where the backend exists: a node that has no such
 * backend or server is reported and left alone. The state is read back, so "ok" means the node holds the new state.
 * Runtime state is not kept across a restart of HAProxy (docs/load-balancers-trial.md, h).
 */
export async function setServerStateOnNode(client: DataplaneClient, input: LbServerStateInput): Promise<ServerStateOutcome> {
  const backends = await client.backends();
  if (!backends.some((b) => b.name === input.backend)) {
    return { ok: false, error: `This node has no backend ${input.backend}, so nothing was changed.` };
  }
  const before = await client.listRuntimeServers(input.backend);
  if (!before.some((s) => s.name === input.server)) {
    return { ok: false, error: `Backend ${input.backend} has no server ${input.server} on this node, so nothing was changed.` };
  }
  await client.setServerAdminState(input.backend, input.server, input.state);
  const after = (await client.listRuntimeServers(input.backend)).find((s) => s.name === input.server);
  if (!after || after.admin_state !== input.state) {
    return { ok: false, error: `The node did not take the change: the server is ${after?.admin_state ?? "missing"}.` };
  }
  return { ok: true, error: null };
}
