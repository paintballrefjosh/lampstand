// Starts an upgrade through the API, as the Updates page does, and follows it. Run by tests/updater/e2e.sh against its
// throwaway install only. BASE, REPOSITORY (what the checkout's origin is set to), TARGET (the commit expected on offer).
const BASE = process.env.BASE;
const { REPOSITORY, TARGET } = process.env;
const EMAIL = "regression-test@local";
const FIRST = "regression-default-pwd";
const PASSWORD = "regression-smoke-pwd-1";
const jar = new Map();
let failed = 0;

const check = (what, ok, extra = "") => {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${what}${ok || !extra ? "" : `: ${extra}`}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = "GET", body, form } = {}) {
  const headers = { origin: BASE, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
  if (body) headers["content-type"] = "application/json";
  if (form) headers["content-type"] = "application/x-www-form-urlencoded";
  const res = await fetch(BASE + path, { method, headers, redirect: "manual", body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined });
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const i = pair.indexOf("=");
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json };
}

async function signIn(password) {
  jar.clear();
  const { json } = await call("/api/auth/csrf");
  await call("/api/auth/callback/credentials", { method: "POST", form: { csrfToken: json.csrfToken, email: EMAIL, password, callbackUrl: `${BASE}/` } });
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
    } catch { /* the app is restarting */ }
    await sleep(3000);
  }
  return last;
}

await signIn(FIRST);
await call("/api/v1/me/change-password", { method: "POST", body: { newPassword: PASSWORD } });
await signIn(PASSWORD);

// The setting first says something else: the button must explain itself.
await call("/api/v1/settings/updates.repository", { method: "PUT", body: { value: "https://git.example.test/someone/else" } });
let s = await status((x) => x.plan?.target?.commit === TARGET, 420);
check("the updater offers the new commit", s?.plan?.target?.commit === TARGET, JSON.stringify(s?.plan));
if (process.env.UNFINISHED) check("says the last upgrade did not finish", s?.plan?.unfinished?.length === 1, JSON.stringify(s?.plan));
check("a different repository setting blocks it, saying how to fix it", !!s?.blockers.find((b) => b.id === "origin" && b.fix.includes("git remote set-url")));
let r = await call("/api/v1/admin/updates/start", { method: "POST", body: { target: TARGET, password: PASSWORD, acceptUnchecked: true } });
check("... and a start is refused", r.status === 409, `status ${r.status}`);

await call("/api/v1/settings/updates.repository", { method: "PUT", body: { value: REPOSITORY } });
s = await status((x) => x.blockers.length === 0, 60);
check("nothing else blocks it", s?.blockers.length === 0, JSON.stringify(s?.blockers));
check("tests are reported as unchecked for this repository", s?.plan?.target?.ciChecked === false);
r = await call("/api/v1/admin/updates/start", { method: "POST", body: { target: TARGET, password: PASSWORD } });
check("an unchecked version needs saying so", r.status === 400, `status ${r.status}`);
r = await call("/api/v1/admin/updates/start", { method: "POST", body: { target: TARGET, password: "wrong", acceptUnchecked: true } });
check("a wrong password is refused", r.status === 403, `status ${r.status}`);
r = await call("/api/v1/admin/updates/start", { method: "POST", body: { target: TARGET, password: PASSWORD, acceptUnchecked: true } });
check("starts", r.status === 201 && r.json?.rollout?.state === "queued", `status ${r.status} ${JSON.stringify(r.json)}`);
r = await call("/api/v1/admin/updates/start", { method: "POST", body: { target: TARGET, password: PASSWORD, acceptUnchecked: true } });
check("only one at a time", r.status === 409, `status ${r.status}`);

s = await status((x) => x.rollout && !["queued", "running"].includes(x.rollout.state), 1500);
check("succeeds, reported by the recreated app and updater", s?.rollout?.state === "succeeded", s?.rollout?.steps[0]?.log.slice(-2000));
check("the log came with it", !!s?.rollout?.steps[0]?.log.includes("Done in"));
check("the app runs the new build", s?.runningBuild === TARGET.slice(0, 12), s?.runningBuild);
s = await status((x) => x.plan?.rollbackTo && x.blockers.length === 0, 420);
check("offers to go back", !!s?.plan?.rollbackTo);
r = await call("/api/v1/admin/updates/rollback", { method: "POST", body: { password: PASSWORD } });
check("starts going back", r.status === 201, `status ${r.status} ${JSON.stringify(r.json)}`);
s = await status((x) => x.rollout?.kind === "rollback" && !["queued", "running"].includes(x.rollout.state), 1500);
check("goes back", s?.rollout?.state === "succeeded" && s?.runningBuild !== TARGET.slice(0, 12), s?.rollout?.steps[0]?.log.slice(-2000));
process.exit(failed ? 1 : 0);
