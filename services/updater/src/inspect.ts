/** What the supervisor knows from the checkout: where it is, what an upgrade would bring, and whether one can run. */
import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { UPGRADE_PROTOCOL, githubRepositoryPath, type UpgradeAgentReport, type UpgradeTarget } from "@lampstand/shared";

export type Run = (cmd: string, args: string[], cwd: string) => Promise<string>;

export const run: Run = (cmd, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split("\n").slice(-3).join(" ")));
      else resolve(stdout.trim());
    });
  });

const INFRA_PATHS = ["infra/caddy", "infra/docker-compose.yml", "infra/docker-compose.prod.yml", "infra/docker-compose.cluster.yml", "infra/garage"];

/** The head commit of the newest successful CI run on master, or null when that cannot be read. */
export async function newestPassed(origin: string, get: typeof fetch = fetch): Promise<string | null> {
  const repo = githubRepositoryPath(origin);
  if (!repo) return null;
  try {
    const res = await get(`https://api.github.com/repos/${repo}/actions/workflows/ci.yml/runs?branch=master&event=push&status=success&per_page=1`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "lampstand-updater" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { workflow_runs?: Array<{ head_sha?: unknown }> };
    const sha = body.workflow_runs?.[0]?.head_sha;
    return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** A value from .env, read the way the scripts read it. */
export function envValue(text: string, key: string): string {
  const line = text.split("\n").filter((l) => l.startsWith(`${key}=`)).pop();
  if (!line) return "";
  return line.slice(key.length + 1).replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1").trim();
}

export function newSettingNames(diff: string): string[] {
  const names = diff.split("\n").map((l) => /^\+#? ?([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter((n): n is string => !!n);
  return [...new Set(names)].sort();
}

/**
 * `running`: the build id the app on this node reports. When it is an earlier commit than the one checked out, an
 * upgrade stopped half way (or the code was pulled by hand and never built): what runs is then the version to compare
 * with, and the checked-out one is on offer.
 */
export async function inspectCheckout(dir: string, running: string | null = null, exec: Run = run, passed: typeof newestPassed = newestPassed): Promise<UpgradeAgentReport> {
  const git = (...args: string[]) => exec("git", args, dir);
  const versionOf = async (commit: string): Promise<string | null> => {
    try {
      return /^export const APP_VERSION = "(v\d+\.\d+)";/m.exec(await git("show", `${commit}:packages/shared/src/version.ts`))?.[1] ?? null;
    } catch {
      return null;
    }
  };
  const read = (file: string) => readFile(join(dir, file), "utf8").catch(() => "");

  const report: UpgradeAgentReport = { protocol: UPGRADE_PROTOCOL, checkedAt: new Date().toISOString(), origin: "", head: "", dirty: null, freeMb: null, rollbackTo: null, target: null, error: null };
  try {
    // The configured address, not `remote get-url`, which applies url.insteadOf rewrites.
    report.origin = await git("config", "--get", "remote.origin.url");
    report.head = await git("rev-parse", "HEAD");
    report.dirty = (await git("status", "--porcelain", "--untracked-files=no")).split("\n")[0] || null;
    // The container's root file system sits where Docker keeps its images.
    const free = (await exec("df", ["-Pm", "/"], dir)).split("\n")[1]?.split(/\s+/)[3];
    report.freeMb = free ? Number(free) : null;

    const prev = envValue(await read("data/upgrade/state"), "PREV_COMMIT");
    // A build id is the commit's first 12 characters; with anything after it the build had local changes, which says nothing.
    let base = report.head;
    if (running && /^[0-9a-f]{12}$/.test(running) && !report.head.startsWith(running)) {
      const commit = await git("rev-parse", "--verify", "--quiet", `${running}^{commit}`).catch(() => "");
      if (commit && (await git("merge-base", "--is-ancestor", commit, "HEAD").then(() => true, () => false))) base = commit;
    }
    // upgrade.sh leaves this while it has the node out of the load balancer.
    const drained = await access(join(dir, "data/upgrade/drained")).then(() => true, () => false);
    report.unfinished = base !== report.head || drained;

    // Only backwards: going back to something newer is an upgrade, with its own checks.
    const earlier = /^[0-9a-f]{40}$/.test(prev) && prev !== report.head && (await git("merge-base", "--is-ancestor", prev, "HEAD").then(() => true, () => false));
    if (earlier) report.rollbackTo = { commit: prev, version: await versionOf(prev) };

    await git("fetch", "--quiet", "--tags", "origin");
    const passedSha = await passed(report.origin);
    const candidate = passedSha ?? (await git("rev-parse", "origin/master"));
    const newer = Number(await git("rev-list", "--count", `HEAD..${candidate}`)) > 0 && Number(await git("rev-list", "--count", `${candidate}..HEAD`)) === 0;
    // Nothing newer to fetch, but the last one is not finished: offer what is checked out, if it came from master.
    const finish = !newer && report.unfinished && (await git("merge-base", "--is-ancestor", "HEAD", "origin/master").then(() => true, () => false));
    if (newer || finish) {
      const commit = newer ? candidate : report.head;
      const behind = Number(await git("rev-list", "--count", `${base}..${commit}`));
      const env = await read(".env");
      const target: UpgradeTarget = {
        commit,
        version: await versionOf(commit),
        // Finishing installs what is here already; it was checked when it was first asked for.
        ciChecked: passedSha !== null && (newer || (await git("merge-base", "--is-ancestor", commit, passedSha).then(() => true, () => false))),
        commits: behind,
        migrations: (await git("diff", "--name-only", "--diff-filter=A", base, commit, "--", "apps/api/migrations")).split("\n").filter((f) => f.endsWith(".sql")).length,
        newSettings: newSettingNames(await git("diff", base, commit, "--", ".env.example")),
        infraChanged: (await git("diff", "--name-only", base, commit, "--", ...INFRA_PATHS)) !== "",
        images: envValue(env, "IMAGE_REGISTRY") ? "pull" : "build",
      };
      report.target = target;
    }
  } catch (err) {
    report.error = (err as Error).message;
  }
  return report;
}
