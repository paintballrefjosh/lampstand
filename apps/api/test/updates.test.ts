import { describe, expect, it } from "vitest";
import { compareAppVersions, describeUpdateInterval, isRepositoryName, updateIntervalMinutes, validateSettingValue } from "@lampstand/shared";
import { buildCommit, changesSince, latestVersion, toCommit, type Fetcher } from "../src/updates/github";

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

describe("update check", () => {
  it("orders versions by number, not by text", () => {
    expect(compareAppVersions("v1.10", "v1.9")).toBeGreaterThan(0);
    expect(compareAppVersions("v2.0", "v1.99")).toBeGreaterThan(0);
    expect(compareAppVersions("v1.4", "v1.4")).toBe(0);
    expect(compareAppVersions("nonsense", "v1.4")).toBe(0);
  });

  it("accepts only owner/name as a repository", () => {
    expect(isRepositoryName("paintballrefjosh/lampstand")).toBe(true);
    for (const bad of ["a/b/c", "a/..", "a", "a/b?x=1", "https://github.com/a/b", "a b/c"]) expect(isRepositoryName(bad)).toBe(false);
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
    const { get } = answers([[/version\.ts$/, 200, '/** x */\nexport const APP_VERSION = "v1.7";\n']]);
    expect(await latestVersion("o/r", get)).toBe("v1.7");
    await expect(latestVersion("o/r", answers([[/./, 200, "nothing"]]).get)).rejects.toThrow(/could not be read/);
    await expect(latestVersion("o/r", answers([[/./, 404, ""]]).get)).rejects.toThrow(/no such repository/);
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
    const r = await changesSince("o/r", "abcdef1", get);
    expect(r.commits.map((c) => c.title)).toEqual(["change 2", "change 1"]);
    expect(r).toMatchObject({ totalCommits: 2, approximate: false });
  });

  it("reads the last page when there are more commits than one page", async () => {
    const { get, asked } = answers([
      [/page=3$/, 200, { commits: [raw(201), raw(202)] }],
      [/compare/, 200, { total_commits: 202, commits: [raw(1)] }],
    ]);
    const r = await changesSince("o/r", "abcdef1", get);
    expect(r.commits[0]?.title).toBe("change 202");
    expect(r.totalCommits).toBe(202);
    expect(asked).toHaveLength(2);
  });

  it("falls back to the latest commits when GitHub does not know the build", async () => {
    const { get } = answers([
      [/compare/, 404, {}],
      [/commits\?sha=master/, 200, [raw(3)]],
    ]);
    expect(await changesSince("o/r", "abcdef1", get)).toMatchObject({ approximate: true, baseBuild: null, totalCommits: 1 });
  });

  it("says when GitHub is limiting requests", async () => {
    await expect(changesSince("o/r", "abcdef1", answers([[/./, 403, {}]]).get)).rejects.toThrow(/limiting/);
  });
});
