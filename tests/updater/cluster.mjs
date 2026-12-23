// Upgrades a three-node cluster through the API, as the Updates page does. Run by tests/updater/cluster.sh against its
// simulated cluster only. PHASE=good|fail; BASES (one address per node, used like a load balancer), REPOSITORY, TARGET.
const BASES = process.env.BASES.split(",");
const { REPOSITORY, TARGET, PHASE, ENGINE } = process.env;
const EMAIL = "regression-test@local";
const FIRST = "regression-default-pwd";
const PASSWORD = "regression-smoke-pwd-1";
const jar = new Map();
let failed = 0;
let base = BASES[0];

const check = (what, ok, extra = "") => {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${what}${ok || !extra ? "" : `: ${extra}`}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = "GET", body, form } = {}) {
  let last;
  // The next node when one is down or restarting.
  for (const candidate of [base, ...BASES.filter((b) => b !== base)]) {
    const headers = { origin: candidate, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
    if (body) headers["content-type"] = "application/json";
    if (form) headers["content-type"] = "application/x-www-form-urlencoded";
    try {
      const res = await fetch(candidate + path, { method, headers, redirect: "manual", signal: AbortSignal.timeout(15_000), body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined });
      if (res.status >= 500) { last = new Error(`status ${res.status}`); continue; }
      base = candidate;
      for (const line of res.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const i = pair.indexOf("=");
        jar.set(pair.slice(0, i), pair.slice(i + 1));
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, json };
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

async function signIn(password) {
  jar.clear();
  const { json } = await call("/api/auth/csrf");
  await call("/api/auth/callback/credentials", { method: "POST", form: { csrfToken: json.csrfToken, email: EMAIL, password, callbackUrl: `${base}/` } });
}

async function status(until, seconds) {
  let last = null;
  for (let i = 0; i < seconds; i += 3) {
    try {
      const r = await call("/api/v1/admin/updates/upgrade");
      if (r.status === 200) {
        last = r.json;
        if (until(last)) return last;
      }
    } catch { /* restarting */ }
    await sleep(3000);
  }
  return last;
}
const over = (x) => x.rollout && !["queued", "running"].includes(x.rollout.state);
const states = (s) => s?.rollout?.steps.map((x) => `${x.nodeId}:${x.state}`).join(" ");
const logs = (s) => s?.rollout?.steps.map((x) => `\n--- ${x.nodeId}\n${x.log.slice(-1500)}`).join("");
// Ready for the next request: the given nodes are on offer and nothing stands in the way.
const offering = (nodes) => (x) => x.blockers.length === 0 && x.plan?.upgrade.join() === nodes.join();
const start = () => call("/api/v1/admin/updates/start", { method: "POST", body: { target: TARGET, password: PASSWORD, acceptUnchecked: true } });

await signIn(PASSWORD);
if ((await call("/api/v1/me")).status !== 200) {
  await signIn(FIRST);
  await call("/api/v1/me/change-password", { method: "POST", body: { newPassword: PASSWORD } });
  await signIn(PASSWORD);
}
await call("/api/v1/settings/updates.repository", { method: "PUT", body: { value: REPOSITORY } });

const ALL = ["sim-1", "sim-2", "sim-3"];
let s = await status((x) => x.plan?.target?.commit === TARGET && offering(ALL)(x), 480);
check("offers the new commit to all three nodes, in order", !!s && offering(ALL)(s) && s.plan.target.commit === TARGET, JSON.stringify({ b: s?.blockers, p: s?.plan }));

let r = await start();
check("starts", r.status === 201, `status ${r.status} ${JSON.stringify(r.json)}`);
check("one step per node", r.json?.rollout?.steps.map((x) => x.nodeId).join() === ALL.join(), states(r.json));

if (PHASE === "fail") {
  s = await status(over, 1800);
  check("a node that fails rolls back and stops the rollout", states(s) === "sim-1:rolled_back sim-2:canceled sim-3:canceled" && s.rollout.state === "rolled_back", states(s) + logs(s));
  s = await status((x) => x.plan && x.blockers.length === 0, 480);
  check("the failed version is not offered as the way back", s?.plan?.rollbackTo?.commit !== TARGET, JSON.stringify(s?.plan?.rollbackTo));
} else {
  s = await status((x) => x.rollout.steps[0].state === "running", 60);
  check("the others wait while the first node works", states(s) === "sim-1:running sim-2:queued sim-3:queued", states(s));
  r = await call("/api/v1/admin/updates/cancel", { method: "POST", body: {} });
  check("can be told to stop after this node", r.status === 201, `status ${r.status} ${JSON.stringify(r.json)}`);
  s = await status(over, 1500);
  check("finishes that node and no other", states(s) === "sim-1:succeeded sim-2:canceled sim-3:canceled" && s.rollout.state === "canceled", states(s) + logs(s));
  // A database the nodes do not run cannot be backed up by the script, which must say so.
  if (ENGINE === "yugabyte") check("the log says that the external database was not backed up", !!s?.rollout?.steps[0].log.includes("the database is external"), logs(s));
  else check("the first node took the backup", !!s?.rollout?.steps[0].log.includes("backup done"));

  s = await status(offering(["sim-2", "sim-3"]), 480);
  check("then offers only the nodes that are behind", !!s && offering(["sim-2", "sim-3"])(s), JSON.stringify({ b: s?.blockers, p: s?.plan }));
  r = await start();
  check("starts again", r.status === 201, `status ${r.status} ${JSON.stringify(r.json)}`);
  s = await status(over, 1800);
  check("finishes them one after the other", states(s) === "sim-2:succeeded sim-3:succeeded" && s.rollout.state === "succeeded", states(s) + logs(s));
  check("only the first of a rollout backs up", !s?.rollout?.steps[1].log.includes("backup done"));
  check("each node was drained and put back", !!s?.rollout?.steps.every((x) => x.log.includes("drain flag set") && x.log.includes("drain flag cleared")), logs(s));

  s = await status((x) => x.plan?.rollbackTo && x.blockers.length === 0 && x.plan.rollback.length === 3, 480);
  check("offers to go back, last node first", s?.plan?.rollback.join() === "sim-3,sim-2,sim-1", JSON.stringify(s?.plan));
  r = await call("/api/v1/admin/updates/rollback", { method: "POST", body: { password: PASSWORD } });
  check("starts going back", r.status === 201, `status ${r.status} ${JSON.stringify(r.json)}`);
  s = await status((x) => x.rollout?.kind === "rollback" && over(x), 2400);
  check("goes back on every node", states(s) === "sim-3:succeeded sim-2:succeeded sim-1:succeeded", states(s) + logs(s));
}
process.exit(failed ? 1 : 0);
