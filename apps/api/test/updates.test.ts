import { describe, expect, it } from "vitest";
import { compareAppVersions, describeUpdateInterval, parseUpdateRepository, resolveUpdateRepository, updateIntervalMinutes, validateSettingValue } from "@lampstand/shared";
import { buildCommit, changesSince, latestVersion, toCommit, type Fetcher } from "../src/updates/source";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const raw = (n: number, message = `change ${n}`) => ({ sha: sha(n), commit: { message, committer: { date: "2026-12-01T00:00:00Z" } } });
const answers = (routes: Array<[RegExp, number, unknown]>): { get: Fetcher; asked: string[] } => {
  const asked: string[] = [];
  const get: Fetcher = async (url) => {
    asked.push(url);
    const hit = routes.find(([re]) => re.test(url));
    if (!hit) throw new Error(`unexpected request ${url}`);
    return { status: hit[1], text: typeof hit[2] === "string" ? hit[2] : JSON.stringify(hit[2]) };
  };
  return { get, asked };
};

const github = parseUpdateRepository("https://github.com/o/r")!;
const own = parseUpdateRepository("https://git.example.org/o/r")!;
const VERSION = 'export const APP_VERSION = "v1.7";\n';

describe("update check", () => {
  it("orders versions by number, not by text", () => {
    expect(compareAppVersions("v1.10", "v1.9")).toBeGreaterThan(0);
    expect(compareAppVersions("v2.0", "v1.99")).toBeGreaterThan(0);
    expect(compareAppVersions("v1.4", "v1.4")).toBe(0);
    expect(compareAppVersions("nonsense", "v1.4")).toBe(0);
  });

  it("takes the repository as a full web address", () => {
    expect(parseUpdateRepository("https://github.com/a/b.git/")).toMatchObject({ url: "https://github.com/a/b", path: "a/b" });
    expect(parseUpdateRepository("http://git.example.org:3000/group/sub/b")?.path).toBe("group/sub/b");
    for (const bad of ["a/b", "https://github.com/a", "https://github.com/a/b/c", "https://u:p@example.org/a/b", "https://example.org/a/b?x=1", "ssh://example.org/a/b", "/srv/git/repo"]) {
      expect(parseUpdateRepository(bad)).toBeNull();
    }
    expect(validateSettingValue("updates.repository", "a/b")).toMatch(/full web address/);
    expect(validateSettingValue("updates.repository", "http://127.0.0.1/a/b")).toMatch(/may contact|may not contact|dashboard may not/);
    expect(validateSettingValue("updates.repository", "https://git.example.org/a/b")).toBeNull();
  });

  it("still reads a saved owner/name as GitHub", () => {
    expect(resolveUpdateRepository("a/b")).toBe("https://github.com/a/b");
    expect(resolveUpdateRepository("")).toBe("https://github.com/paintballrefjosh/lampstand");
  });

  it("finds out what kind of server another host is", async () => {
    const gitea = answers([[/\/api\/v1\/repos\/o\/r\/raw\//, 200, VERSION]]);
    expect(await latestVersion(own, gitea.get)).toEqual({ version: "v1.7", kind: "gitea" });
    const gitlab = answers([
      [/\/api\/v1\//, 404, ""],
      [/\/api\/v4\/projects\/o%2Fr\//, 200, VERSION],
    ]);
    expect(await latestVersion(own, gitlab.get)).toEqual({ version: "v1.7", kind: "gitlab" });
  });

  it("reads GitLab's and Gitea's commit lists, newest first", async () => {
    const lab = (n: number) => ({ id: sha(n), message: `change ${n}`, committed_date: "2026-12-01T00:00:00Z" });
    const gitlab = await changesSince(own, "gitlab", "abcdef1", answers([[/compare\?from=abcdef1&to=master$/, 200, { commits: [lab(1), lab(2)] }]]).get);
    expect(gitlab.commits.map((c) => c.title)).toEqual(["change 2", "change 1"]);
    const gitea = await changesSince(own, "gitea", "abcdef1", answers([[/compare\/abcdef1\.\.\.master$/, 200, { total_commits: 2, commits: [raw(2), raw(1)] }]]).get);
    expect(gitea.commits.map((c) => c.title)).toEqual(["change 2", "change 1"]);
  });

  it("reads the check interval in minutes, hours and days, within limits", () => {
    expect(updateIntervalMinutes("15m")).toBe(15);
    expect(updateIntervalMinutes("6h")).toBe(360);
    expect(updateIntervalMinutes("30d")).toBe(43_200);
    for (const bad of ["14m", "31d", "0h", "h", "6", "1.5h", 6]) expect(updateIntervalMinutes(bad)).toBeNull();
    expect(validateSettingValue("updates.check_interval", "5m")).toMatch(/15 minutes/);
    expect(describeUpdateInterval("1d")).toBe("every day");
    expect(describeUpdateInterval("30m")).toBe("every 30 minutes");
  });

  it("reads the version file on master", async () => {
    const { get } = answers([[/version\.ts$/, 200, `/** x */\n${VERSION}`]]);
    expect(await latestVersion(github, get)).toEqual({ version: "v1.7", kind: "github" });
    await expect(latestVersion(github, answers([[/./, 200, "nothing"]]).get)).rejects.toThrow(/could not be read/);
    await expect(latestVersion(github, answers([[/./, 404, ""]]).get)).rejects.toThrow(/no such repository/);
  });

  it("takes the commit from a build id", () => {
    expect(buildCommit("73039a3abcde")).toBe("73039a3abcde");
    expect(buildCommit("73039a3abcde-1a2b3c4d")).toBe("73039a3abcde");
    expect(buildCommit("dev")).toBeNull();
    expect(buildCommit(null)).toBeNull();
  });

  it("splits a commit message and drops attribution trailers", () => {
    const c = toCommit(raw(1, "Title\n\nWhy it changed.\n\nCo-Authored-By: someone <a@example.org>\n"));
    expect(c).toMatchObject({ title: "Title", body: "Why it changed." });
    expect(toCommit({ sha: "../evil", commit: { message: "x" } })).toBeNull();
  });

  it("lists the commits since the build, newest first", async () => {
    const { get } = answers([[/compare\/abcdef1\.\.\.master/, 200, { total_commits: 2, commits: [raw(1), raw(2)] }]]);
    const r = await changesSince(github, "github", "abcdef1", get);
    expect(r.commits.map((c) => c.title)).toEqual(["change 2", "change 1"]);
    expect(r).toMatchObject({ totalCommits: 2, approximate: false });
  });

  it("reads the last page when there are more commits than one page", async () => {
    const { get, asked } = answers([
      [/page=3$/, 200, { commits: [raw(201), raw(202)] }],
      [/compare/, 200, { total_commits: 202, commits: [raw(1)] }],
    ]);
    const r = await changesSince(github, "github", "abcdef1", get);
    expect(r.commits[0]?.title).toBe("change 202");
    expect(r.totalCommits).toBe(202);
    expect(asked).toHaveLength(2);
  });

  it("falls back to the latest commits when the repository does not know the build", async () => {
    const { get } = answers([
      [/compare/, 404, {}],
      [/commits\?sha=master/, 200, [raw(3)]],
    ]);
    expect(await changesSince(github, "github", "abcdef1", get)).toMatchObject({ approximate: true, baseBuild: null, totalCommits: 1 });
  });

  it("says when the server is limiting requests", async () => {
    await expect(changesSince(github, "github", "abcdef1", answers([[/./, 403, {}]]).get)).rejects.toThrow(/limiting/);
  });
});
