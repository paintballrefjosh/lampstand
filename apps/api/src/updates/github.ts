import type { UpdateCommit } from "@lampstand/shared";
import { parseAppVersion } from "@lampstand/shared";
import { outboundFetch } from "../net/outbound";

/** The GitHub reads of the update check. Public repositories only: no token is sent. */

export const MAX_COMMITS = 100;
const TIMEOUT_MS = 15_000;
const LIMIT_BYTES = 8 * 1024 * 1024;
const VERSION_FILE = "packages/shared/src/version.ts";

export type Fetcher = (url: string, accept: string) => Promise<{ status: number; text: string }>;

export const githubFetch: Fetcher = async (url, accept) => {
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
      throw new Error("GitHub's answer was too large.");
    }
    chunks.push(value);
  }
  return { status: res.status, text: Buffer.concat(chunks).toString("utf8") };
};

function failure(status: number): Error {
  if (status === 403 || status === 429) return new Error("GitHub is limiting requests from this address. The check is tried again later.");
  if (status === 404) return new Error("GitHub has no such repository or file (only public repositories can be checked).");
  return new Error(`GitHub answered HTTP ${status}.`);
}

/** The version named in the version file on master. */
export async function latestVersion(repository: string, get: Fetcher): Promise<string> {
  const res = await get(`https://raw.githubusercontent.com/${repository}/master/${VERSION_FILE}`, "text/plain");
  if (res.status !== 200) throw failure(res.status);
  const version = /^export const APP_VERSION = "([^"]+)";/m.exec(res.text)?.[1];
  if (!version || !parseAppVersion(version)) throw new Error("The version file on master could not be read.");
  return version;
}

/** The commit of a build id ("<sha>" or "<sha>-<hash of uncommitted changes>"), or null for "dev" and the like. */
export function buildCommit(build: string | null | undefined): string | null {
  return /^([0-9a-f]{7,40})(?:-[0-9a-f]+)?$/.exec(build ?? "")?.[1] ?? null;
}

interface RawCommit {
  sha?: unknown;
  commit?: { message?: unknown; committer?: { date?: unknown } };
}

/** Title and body of a commit message; the attribution trailers are not part of a changelog. */
export function toCommit(raw: RawCommit): UpdateCommit | null {
  const message = raw.commit?.message;
  if (typeof raw.sha !== "string" || !/^[0-9a-f]{40}$/.test(raw.sha) || typeof message !== "string") return null;
  const [title = "", ...rest] = message.replace(/\r/g, "").split("\n");
  const body = rest
    .filter((line) => !/^(Co-Authored-By|Signed-off-by|Claude-Session):/i.test(line) && !line.includes("Generated with [Claude Code]"))
    .join("\n")
    .trim();
  const date = raw.commit?.committer?.date;
  return { sha: raw.sha, title: title.slice(0, 300), body: body.slice(0, 2000), date: typeof date === "string" ? date : "" };
}

export interface Changes {
  commits: UpdateCommit[];
  totalCommits: number;
  approximate: boolean;
  baseBuild: string | null;
}

const API = "application/vnd.github+json";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("GitHub's answer could not be read.");
  }
}

const commitsOf = (list: unknown): UpdateCommit[] =>
  (Array.isArray(list) ? (list as RawCommit[]) : []).map(toCommit).filter((c): c is UpdateCommit => c !== null);

/**
 * What master has that the running build does not, newest first. When the build is not a commit GitHub knows (a local
 * commit, no git checkout), the latest commits on master are listed instead and marked approximate.
 */
export async function changesSince(repository: string, build: string | null, get: Fetcher): Promise<Changes> {
  const base = buildCommit(build);
  if (base) {
    const url = `https://api.github.com/repos/${repository}/compare/${base}...master`;
    const first = await get(`${url}?per_page=${MAX_COMMITS}`, API);
    if (first.status === 200) {
      const body = parseJson(first.text) as { total_commits?: unknown; commits?: unknown };
      const total = typeof body.total_commits === "number" ? body.total_commits : 0;
      let commits = commitsOf(body.commits);
      // The comparison lists oldest first: when it does not fit, the last page holds the newest.
      if (total > MAX_COMMITS) {
        const last = Math.ceil(total / MAX_COMMITS);
        const res = await get(`${url}?per_page=${MAX_COMMITS}&page=${last}`, API);
        if (res.status !== 200) throw failure(res.status);
        commits = commitsOf((parseJson(res.text) as { commits?: unknown }).commits);
      }
      return { commits: commits.reverse(), totalCommits: Math.max(total, commits.length), approximate: false, baseBuild: base };
    }
    if (first.status !== 404 && first.status !== 422) throw failure(first.status);
  }
  const res = await get(`https://api.github.com/repos/${repository}/commits?sha=master&per_page=30`, API);
  if (res.status !== 200) throw failure(res.status);
  const commits = commitsOf(parseJson(res.text));
  return { commits, totalCommits: commits.length, approximate: true, baseBuild: null };
}
