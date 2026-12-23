/**
 * For a check made by ANOTHER client than the one that made the change. Behind a load balancer the two can be on different
 * nodes, and only the client that made the change carries the read-your-writes cookie: everyone else sees it "within about a
 * second" (`BUS_POLL_MS`, .claude/rules/cluster.md). Asks again for up to 3 s; on one node the first answer is already right.
 */
export async function soon(check, ms = 3_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
}
