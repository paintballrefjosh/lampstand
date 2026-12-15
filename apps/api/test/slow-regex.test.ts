import { describe, expect, it } from "vitest";
import {
  alertDestinationProblem,
  escapeRegExp,
  ffmpegMissingStream,
  INBOUND_KEYS,
  monitorScheduleProblem,
  prometheusRows,
  sqlReadProblem,
  trimTrailingSlashes,
  validateSettingValue,
  ytdlpOffline,
} from "@lampstand/shared";
import { parseDbUrl } from "@lampstand/shared/db";

// Code scanning (CodeQL js/polynomial-redos, js/redos) found patterns whose time grew with the square of a hostile input. Each
// rewrite keeps the answers the old pattern gave; the timing cases are inputs that took seconds before and must now be instant.
const FAST_MS = 250;
function quick(fn: () => unknown): void {
  const started = performance.now();
  fn();
  expect(performance.now() - started).toBeLessThan(FAST_MS);
}

describe("trimTrailingSlashes", () => {
  it("drops only the slashes at the end", () => {
    expect(trimTrailingSlashes("https://a.example.org///")).toBe("https://a.example.org");
    expect(trimTrailingSlashes("https://a.example.org/x/")).toBe("https://a.example.org/x");
    expect(trimTrailingSlashes("/")).toBe("");
    expect(trimTrailingSlashes("")).toBe("");
    expect(trimTrailingSlashes("a")).toBe("a");
  });
  it("is linear on a long run of slashes that does not end the string", () => {
    quick(() => trimTrailingSlashes(`${"/".repeat(200_000)}x`));
  });
});

describe("escapeRegExp", () => {
  it("matches the text literally", () => {
    const text = "a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o";
    expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).toBe(true);
    expect(new RegExp(escapeRegExp("a.b")).test("axb")).toBe(false);
  });
});

describe("parseDbUrl", () => {
  it("takes the userinfo up to the last @, as before", () => {
    const p = parseDbUrl("postgres://u:p@ss@h1:5433,h2/db")!;
    expect(p.userinfo).toBe("u:p@ss@");
    expect(p.seeds).toEqual([{ host: "h1", port: "5433" }, { host: "h2", port: "" }]);
    expect(p.rest).toBe("/db");
    expect(parseDbUrl("postgresql://h?x=1")).toEqual({ scheme: "postgresql://", userinfo: "", seeds: [{ host: "h", port: "" }], rest: "?x=1" });
    expect(parseDbUrl("postgres://u@/db")).toBeNull();
    expect(parseDbUrl("mysql://h/db")).toBeNull();
  });
  it("is fast on an authority full of @", () => {
    quick(() => parseDbUrl(`postgres://${'@"'.repeat(50_000)}`));
  });
});

describe("monitor schedules", () => {
  it("still reads a schedule and refuses a bad one", () => {
    expect(monitorScheduleProblem("Sun 08:00-13:00; Mon-Fri 18:30 - 20:30")).toBeNull();
    expect(monitorScheduleProblem("Sun 08:00")).not.toBeNull();
  });
  it("is fast on a long run of dashes", () => {
    quick(() => monitorScheduleProblem(`t -${"!-".repeat(50_000)}`));
  });
});

describe("sqlReadProblem preamble", () => {
  it("skips comments and parentheses before the keyword", () => {
    expect(sqlReadProblem("-- a\n/* b */ ((SELECT 1))")).toBeNull();
    expect(sqlReadProblem("/* never closed SELECT 1")).toMatch(/only a query that reads/);
    expect(sqlReadProblem("-- no newline SELECT 1")).toMatch(/only a query that reads/);
  });
  it("is fast on a long run of comment markers", () => {
    quick(() => sqlReadProblem(`--${"*/--".repeat(50_000)}`));
    quick(() => sqlReadProblem(`/*${"/*".repeat(50_000)}`));
  });
});

describe("the inbound address setting", () => {
  it("accepts an address and refuses a broken one", () => {
    expect(validateSettingValue(INBOUND_KEYS.address, "help@church.example.org")).toBeNull();
    expect(validateSettingValue(INBOUND_KEYS.address, "")).toBeNull();
    expect(validateSettingValue(INBOUND_KEYS.address, "help@church")).not.toBeNull();
    expect(validateSettingValue(INBOUND_KEYS.address, "help@.org")).not.toBeNull();
  });
  it("is fast on a long run of dots", () => {
    quick(() => validateSettingValue(INBOUND_KEYS.address, `!@!.${"!.".repeat(50_000)}@`));
  });
});

describe("Prometheus labels", () => {
  it("reads labels", () => {
    expect(prometheusRows('up{job="a",instance="b:9"} 1')).toEqual([expect.objectContaining({ job: "a", instance: "b:9" })]);
  });
  it("is fast on a long identifier with no =", () => {
    quick(() => prometheusRows(`m{${"A".repeat(100_000)}} 1`));
  });
});

describe("ffmpeg and yt-dlp messages", () => {
  it("still reads them", () => {
    expect(ffmpegMissingStream("[fc#0 @ 0x1] Stream specifier ':v:0' in filtergraph description [0:v:0]null matches no streams.")).toBe("video");
    expect(ffmpegMissingStream("Stream specifier ':a:0' in filtergraph description\nsomething else")).toBeNull();
    expect(ytdlpOffline("WARNING: x\nERROR: [youtube] abc: Video unavailable").message).toBe("Video unavailable");
    expect(ytdlpOffline("ERROR: Unable to download").message).toBe("Unable to download");
  });
  it("is fast on repeated prefixes", () => {
    quick(() => ffmpegMissingStream("Stream specifier ':a:' in filtergraph".repeat(20_000)));
    quick(() => ytdlpOffline(`ERROR:${"[".repeat(100_000)}`));
  });
});

describe("alert channel host lists", () => {
  it("does not look up names on the prototype", () => {
    for (const type of ["constructor", "toString", "__proto__"]) {
      expect(() => alertDestinationProblem(type as never, "https://hooks.example.org/x")).not.toThrow();
    }
  });
});
