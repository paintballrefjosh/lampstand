import { describe, expect, it } from "vitest";
import { clusterVersionResult, haproxyVersionResult, apiVersionResult, worstStatus } from "../src/load-balancers/status/check-rules";
import { compareWithSeries, parseVersion, sameRelease, versionVerdict } from "../src/load-balancers/status/versions";
import { redactSecrets } from "../src/load-balancers/dataplane/errors";
import { fixtureBody } from "./load-balancers-fixture";

describe("version strings", () => {
  it("reads HAProxy's distribution form and the Data Plane API's build form", () => {
    expect(parseVersion("3.2.25-0ubuntu0.26.04.2")).toEqual({ major: 3, minor: 2, patch: 25 });
    expect(parseVersion("v3.2.21 b1330f53")).toEqual({ major: 3, minor: 2, patch: 21 });
    expect(parseVersion("3.2")).toEqual({ major: 3, minor: 2, patch: null });
    expect(parseVersion("  v10.0.1")).toEqual({ major: 10, minor: 0, patch: 1 });
  });

  it("refuses text that does not start with a version", () => {
    expect(parseVersion("")).toBeNull();
    expect(parseVersion("haproxy 3.2")).toBeNull();
    expect(parseVersion("3")).toBeNull();
    expect(parseVersion("x3.2.1")).toBeNull();
  });

  it("compares the series, not the patch or the build", () => {
    expect(compareWithSeries(parseVersion("3.2.25-0ubuntu")!, "3.2")).toBe(0);
    expect(compareWithSeries(parseVersion("3.1.9")!, "3.2")).toBeLessThan(0);
    expect(compareWithSeries(parseVersion("3.3.0")!, "3.2")).toBeGreaterThan(0);
    expect(compareWithSeries(parseVersion("2.9.9")!, "3.2")).toBeLessThan(0);
    expect(compareWithSeries(parseVersion("4.0.0")!, "3.2")).toBeGreaterThan(0);
  });

  it("says whether two reports name the same release", () => {
    expect(sameRelease(parseVersion("3.2.25-0ubuntu0.26.04.2")!, parseVersion("3.2.25")!)).toBe(true);
    expect(sameRelease(parseVersion("3.2.25")!, parseVersion("3.2.24")!)).toBe(false);
    expect(sameRelease(parseVersion("3.2")!, parseVersion("3.2.0")!)).toBe(false);
  });

  it("gives the verdict against the minimum and the newest tested series (3.2)", () => {
    expect(versionVerdict("3.2.25-0ubuntu0.26.04.2")).toBe("ok");
    expect(versionVerdict("v3.2.21 b1330f53")).toBe("ok");
    expect(versionVerdict("3.1.12")).toBe("too-old");
    expect(versionVerdict("3.3.0")).toBe("untested");
    expect(versionVerdict("4.0.0")).toBe("untested");
    expect(versionVerdict("unknown")).toBe("unreadable");
  });
});

describe("check results", () => {
  it("fails below 3.2 for HAProxy and for the Data Plane API, naming the version needed", () => {
    expect(haproxyVersionResult("3.1.9")).toMatchObject({ key: "haproxy_version", status: "fail" });
    expect(haproxyVersionResult("3.1.9").message).toContain("3.2 or newer is required; this node runs 3.1.9");
    expect(apiVersionResult("v3.1.0 abc").message).toContain("3.2 or newer");
    expect(apiVersionResult("v3.1.0 abc").status).toBe("fail");
  });

  it("warns above the newest tested series, and passes the tested one", () => {
    expect(haproxyVersionResult("3.3.0").status).toBe("warn");
    expect(apiVersionResult("v3.4.8 586847b4").status).toBe("ok");
    expect(apiVersionResult("v3.5.0 zz").status).toBe("warn");
    expect(haproxyVersionResult("3.2.25-0ubuntu0.26.04.2")).toEqual({
      key: "haproxy_version",
      status: "ok",
      message: "HAProxy 3.2.25-0ubuntu0.26.04.2",
    });
  });

  it("fails an unreadable version", () => {
    expect(haproxyVersionResult("mystery").status).toBe("fail");
  });

  it("warns when another checked node of the cluster runs a different release", () => {
    const same = clusterVersionResult(
      { haproxy: "3.2.25-0ubuntu0.26.04.2", api: "v3.2.21 b1330f53" },
      [{ name: "lb2", haproxy: "3.2.25", api: "v3.2.21 b1330f53" }],
    );
    expect(same.status).toBe("ok");
    const differ = clusterVersionResult(
      { haproxy: "3.2.25-0ubuntu0.26.04.2", api: "v3.2.21 b1330f53" },
      [{ name: "lb2", haproxy: "3.2.24", api: "v3.2.21 b1330f53" }],
    );
    expect(differ.status).toBe("warn");
    expect(differ.message).toContain("lb2 runs HAProxy 3.2.24");
    const unchecked = clusterVersionResult({ haproxy: "3.2.25", api: "v3.2.21" }, [{ name: "lb2", haproxy: null, api: null }]);
    expect(unchecked.status).toBe("ok");
  });

  it("takes the worst of several results", () => {
    expect(worstStatus([])).toBe("ok");
    expect(worstStatus([{ key: "a", status: "ok", message: "" }, { key: "b", status: "warn", message: "" }])).toBe("warn");
    expect(worstStatus([{ key: "a", status: "warn", message: "" }, { key: "b", status: "fail", message: "" }])).toBe("fail");
  });
});

describe("redaction of error messages", () => {
  it("replaces the password, basic auth values and password hashes", () => {
    const text = "refused for admin s3cret-pass with Basic YWRtaW46czNjcmV0LXBhc3M= and user x password $6$trialsalt1$QG46lsEaaSZj";
    const out = redactSecrets(text, ["s3cret-pass"]);
    expect(out).not.toContain("s3cret-pass");
    expect(out).not.toContain("YWRtaW46");
    expect(out).not.toContain("$6$");
    expect(out).toContain("[hidden]");
  });

  it("ignores an empty secret rather than replacing every character", () => {
    expect(redactSecrets("plain text", [""])).toBe("plain text");
  });
});

describe("the captured API answers", () => {
  it("are what the version parser reads", () => {
    const api = JSON.parse(fixtureBody("info/info.json")) as { api: { version: string } };
    expect(versionVerdict(api.api.version)).toBe("ok");
    const runtime = JSON.parse(fixtureBody("info/haproxy-runtime-info.json")) as { info: { version: string } };
    expect(runtime.info.version).toBe("3.2.25-0ubuntu0.26.04.2");
    expect(versionVerdict(runtime.info.version)).toBe("ok");
  });
});
