import type { UpdateCommit, UpdateRepository } from "@lampstand/shared";
import { parseAppVersion } from "@lampstand/shared";
import { outboundFetch } from "../net/outbound";

/** The repository reads of the update check: GitHub, GitLab, Gitea/Forgejo. Public repositories only: no token is sent. */

export const MAX_COMMITS = 100;
const TIMEOUT_MS = 15_000;
const LIMIT_BYTES = 8 * 1024 * 1024;
const VERSION_FILE = "packages/shared/src/version.ts";

export type Fetcher = (url: string, accept: string) => Promise<{ status: number; text: string }>;

export const repositoryFetch: Fetcher = async (url, accept) => {
  const res = await outboundFetch(url, { headers: { accept, "user-agent": "lampstand-update-check" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > LIMIT_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("The repository's answer was too large.");
    }
    chunks.push(value);
  }
  return { status: res.status, text: Buffer.concat(chunks).toString("utf8") };
};

export type HostKind = "github" | "gitea" | "gitlab";

function failure(status: number): Error {
  if (status === 403 || status === 429) return new Error("The repository's server refused the request or is limiting requests. The check is tried again later.");
  if (status === 404) return new Error("There is no such repository or file there (only public repositories can be checked).");
  return new Error(`The repository's server answered HTTP ${status}.`);
}

/** Which kinds of server to try. The public sites are known; any other host is asked as each in turn. */
function candidates(repo: UpdateRepository): HostKind[] {
  const host = new URL(repo.origin).hostname;
  if (host === "github.com") return ["github"];
  if (host === "gitlab.com") return ["gitlab"];
  if (host === "codeberg.org") return ["gitea"];
  return ["gitea", "gitlab"];
}

/** Gitea may be installed under a path: the last two segments are the repository, the rest belongs to the server. */
function giteaApi(repo: UpdateRepository): string {
  const parts = repo.path.split("/");
  const name = parts.splice(-2).join("/");
  return `${[repo.origin, ...parts].join("/")}/api/v1/repos/${name}`;
}

/** GitLab names a project by its whole path, subgroups included. */
const gitlabApi = (repo: UpdateRepository): string => `${repo.origin}/api/v4/projects/${encodeURIComponent(repo.path)}/repository`;

const githubApi = (repo: UpdateRepository): string => `https://api.github.com/repos/${repo.path}`;

function versionFileUrl(repo: UpdateRepository, kind: HostKind): string {
  if (kind === "github") return `https://raw.githubusercontent.com/${repo.path}/master/${VERSION_FILE}`;
  if (kind === "gitea") return `${giteaApi(repo)}/raw/${VERSION_FILE}?ref=master`;
  return `${gitlabApi(repo)}/files/${encodeURIComponent(VERSION_FILE)}/raw?ref=master`;
}

export function commitUrlBase(repo: UpdateRepository, kind: HostKind): string {
  return kind === "gitlab" ? `${repo.url}/-/commit/` : `${repo.url}/commit/`;
}

/** The version named in the version file on master, and which kind of server answered. */
export async function latestVersion(repo: UpdateRepository, get: Fetcher): Promise<{ version: string; kind: HostKind }> {
  let problem: Error | null = null;
  for (const kind of candidates(repo)) {
    const res = await get(versionFileUrl(repo, kind), "text/plain");
    if (res.status !== 200) {
      // A 404 from the wrong kind of server says less than another refusal.
      if (!problem || res.status !== 404) problem = failure(res.status);
      continue;
    }
    const version = /^export const APP_VERSION = "([^"]+)";/m.exec(res.text)?.[1];
    if (version && parseAppVersion(version)) return { version, kind };
    problem = new Error("The version file on master could not be read.");
  }
  throw problem!;
}

/** The commit of a build id ("<sha>" or "<sha>-<hash of uncommitted changes>"), or null for "dev" and the like. */
export function buildCommit(build: string | null | undefined): string | null {
  return /^([0-9a-f]{7,40})(?:-[0-9a-f]+)?$/.exec(build ?? "")?.[1] ?? null;
}

/** A commit as GitHub and Gitea give it (`sha`, `commit.*`) or as GitLab does (`id`, `message`, `committed_date`). */
interface RawCommit {
  sha?: unknown;
  commit?: { message?: unknown; committer?: { date?: unknown } };
  id?: unknown;
  message?: unknown;
  committed_date?: unknown;
}

/** Title and body of a commit message; the attribution trailers are not part of a changelog. */
export function toCommit(raw: RawCommit): UpdateCommit | null {
  const sha = raw.sha ?? raw.id;
  const message = raw.commit?.message ?? raw.message;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha) || typeof message !== "string") return null;
  const [title = "", ...rest] = message.replace(/\r/g, "").split("\n");
  const body = rest
    .filter((line) => !/^(Co-Authored-By|Signed-off-by|Claude-Session):/i.test(line) && !line.includes("Generated with [Claude Code]"))
    .join("\n")
    .trim();
  const date = raw.commit?.committer?.date ?? raw.committed_date;
  return { sha, title: title.slice(0, 300), body: body.slice(0, 2000), date: typeof date === "string" ? date : "" };
}

export interface Changes {
  commits: UpdateCommit[];
  totalCommits: number;
  approximate: boolean;
  baseBuild: string | null;
}

const API = "application/json";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("The repository's answer could not be read.");
  }
}

const commitsOf = (list: unknown): UpdateCommit[] =>
  (Array.isArray(list) ? (list as RawCommit[]) : []).map(toCommit).filter((c): c is UpdateCommit => c !== null);

/** Newest first, or null when the server does not know the base commit. */
async function compare(repo: UpdateRepository, kind: HostKind, base: string, get: Fetcher): Promise<{ commits: UpdateCommit[]; total: number } | null> {
  const url =
    kind === "gitlab"
      ? `${gitlabApi(repo)}/compare?from=${base}&to=master`
      : `${kind === "github" ? githubApi(repo) : giteaApi(repo)}/compare/${base}...master`;
  const first = await get(kind === "github" ? `${url}?per_page=${MAX_COMMITS}` : url, API);
  if (first.status === 404 || first.status === 422) return null;
  if (first.status !== 200) throw failure(first.status);
  const body = parseJson(first.text) as { total_commits?: unknown; commits?: unknown };
  let commits = commitsOf(body.commits);
  const total = typeof body.total_commits === "number" ? body.total_commits : commits.length;
  // GitHub lists oldest first, a page at a time: when it does not fit, the last page holds the newest.
  if (kind === "github" && total > MAX_COMMITS) {
    const res = await get(`${url}?per_page=${MAX_COMMITS}&page=${Math.ceil(total / MAX_COMMITS)}`, API);
    if (res.status !== 200) throw failure(res.status);
    commits = commitsOf((parseJson(res.text) as { commits?: unknown }).commits);
  }
  // GitHub and GitLab list oldest first, Gitea newest first.
  if (kind !== "gitea") commits.reverse();
  return { commits: commits.slice(0, MAX_COMMITS), total: Math.max(total, commits.length) };
}

function latestCommitsUrl(repo: UpdateRepository, kind: HostKind): string {
  if (kind === "github") return `${githubApi(repo)}/commits?sha=master&per_page=30`;
  if (kind === "gitea") return `${giteaApi(repo)}/commits?sha=master&limit=30&stat=false`;
  return `${gitlabApi(repo)}/commits?ref_name=master&per_page=30`;
}

/**
 * What master has that the running build does not, newest first. When the build is not a commit the repository knows (a
 * local commit, no git checkout), the latest commits on master are listed instead and marked approximate.
 */
export async function changesSince(repo: UpdateRepository, kind: HostKind, build: string | null, get: Fetcher): Promise<Changes> {
  const base = buildCommit(build);
  if (base) {
    const found = await compare(repo, kind, base, get);
    if (found) return { commits: found.commits, totalCommits: found.total, approximate: false, baseBuild: base };
  }
  const res = await get(latestCommitsUrl(repo, kind), API);
  if (res.status !== 200) throw failure(res.status);
  const commits = commitsOf(parseJson(res.text));
  return { commits, totalCommits: commits.length, approximate: true, baseBuild: null };
}
