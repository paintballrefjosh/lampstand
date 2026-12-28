import { describe, expect, it } from "vitest";
import { compareNodeConfigs, parseSections, redactConfig, redactConfigLine } from "../src/load-balancers/status/config-text";
import { fixtureBody, fixtureFile } from "./load-balancers-fixture";

/** The configuration the API wrote after one change, as the API returns it (a JSON string). */
const afterChange = JSON.parse(fixtureBody("config/raw-get-after-one-change.json")) as string;
/** The hand-written file the trial started from. */
const handWritten = fixtureFile("config/raw-start-shipped.cfg");

describe("redacting haproxy.cfg for display", () => {
  it("hides the userlist hash, the stats login and every password, and keeps the rest", () => {
    const out = redactConfig(afterChange);
    expect(out).not.toMatch(/\$6\$/);
    expect(out).not.toContain("trial-api-pass-2026");
    expect(out).toMatch(/user admin password \[hidden\]/);
    expect(out).toMatch(/stats auth \[hidden\]/);
    // Lines without a secret are unchanged, and the line count is the same (so line numbers still match).
    expect(out.split("\n")).toHaveLength(afterChange.split("\n").length);
    expect(out).toContain("maxconn 2000");
    expect(out).toContain("backend trial_test");
  });

  it("hides secrets in the hand-written file too", () => {
    const out = redactConfig(handWritten);
    expect(out).not.toMatch(/\$6\$/);
    expect(out).not.toContain("trial-api-pass-2026");
    expect(out).toContain("tune.ssl.default-dh-param");
  });

  it("hides an authorization header set in a rule, a basic auth value and credentials in a URL", () => {
    expect(redactConfigLine("    http-request set-header Authorization Basic YWRtaW46c2VjcmV0")).toBe(
      "    http-request set-header Authorization [hidden]",
    );
    expect(redactConfigLine("    http-request return status 200 hdr Authorization \"Basic dG9rZW46eHl6\"")).not.toContain("dG9rZW46eHl6");
    expect(redactConfigLine("    server s1 https://admin:hunter2@10.0.0.5:8443")).toBe("    server s1 https://[hidden]@10.0.0.5:8443");
  });

  it("hides a token or secret written as a key", () => {
    expect(redactConfigLine("    http-request set-var(txn.token) req.hdr(x-token) if { path /a }")).not.toContain("/a");
    expect(redactConfigLine("    crt-list /etc/haproxy/list.txt secret=abc123")).toBe("    crt-list /etc/haproxy/list.txt secret [hidden]");
  });

  it("leaves a line without a secret word alone", () => {
    expect(redactConfigLine("    timeout client 30s")).toBe("    timeout client 30s");
    expect(redactConfigLine("    use_backend web_default if host_app1")).toBe("    use_backend web_default if host_app1");
  });
});

describe("sections of haproxy.cfg", () => {
  it("are keyed by section and hold their lines in file order, without comments or the API's header", () => {
    const sections = parseSections(afterChange);
    expect(sections.has("global")).toBe(true);
    expect(sections.get("backend trial_test")).toEqual(["balance roundrobin", "server web1 web1:8080 check"]);
    expect(sections.get("backend web_app1")).toEqual(["balance roundrobin", "server web1 web1:8080 check"]);
    for (const lines of sections.values()) {
      for (const line of lines) {
        expect(line.startsWith("#")).toBe(false);
        expect(line).not.toMatch(/_md5hash|_version=/);
      }
    }
  });

  it("drops the 'from <defaults>' part of a section line, so rewritten files compare equal", () => {
    const sections = parseSections("frontend http-in from unnamed_defaults_1\n  bind *:80\n");
    expect([...sections.keys()]).toEqual(["frontend http-in"]);
  });
});

describe("comparing the configuration of two nodes", () => {
  it("finds no difference between identical files", () => {
    expect(compareNodeConfigs([{ nodeId: "a", text: afterChange }, { nodeId: "b", text: afterChange }])).toEqual([]);
  });

  it("ignores the API's own header lines, which differ between nodes", () => {
    const other = afterChange.replace("# _version=", "# _version=999\n# _version=");
    expect(compareNodeConfigs([{ nodeId: "a", text: afterChange }, { nodeId: "b", text: other }])).toEqual([]);
  });

  it("reports a section that exists on one node only", () => {
    const withoutBackend = afterChange.replace(/backend trial_test[\s\S]*?(?=\n\S)/, "").replace(/\n\n+/g, "\n\n");
    const found = compareNodeConfigs([{ nodeId: "a", text: afterChange }, { nodeId: "b", text: withoutBackend }]);
    const entry = found.find((d) => d.section === "backend trial_test");
    expect(entry).toBeDefined();
    expect(entry!.nodes.find((n) => n.nodeId === "b")!.present).toBe(false);
    expect(entry!.nodes.find((n) => n.nodeId === "a")!.present).toBe(true);
  });

  it("reports a changed password even though both sides show it as hidden, and shows only redacted lines", () => {
    const changed = afterChange.replace("trial-api-pass-2026", "another-password-2026");
    const found = compareNodeConfigs([{ nodeId: "a", text: afterChange }, { nodeId: "b", text: changed }]);
    const stats = found.find((d) => d.section === "listen stats");
    expect(stats).toBeDefined();
    for (const node of stats!.nodes) {
      expect(node.lines.join("\n")).not.toContain("another-password-2026");
      expect(node.lines.join("\n")).not.toContain("trial-api-pass-2026");
    }
  });

  it("does not count a reordering of global directives as a difference", () => {
    // Swap two lines of the global section (the API reorders them; the directives have no order of their own).
    const lines = afterChange.split("\n");
    const a = lines.findIndex((l) => l === "  master-worker");
    const b = lines.findIndex((l) => l === "  maxconn 2000");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(-1);
    [lines[a], lines[b]] = [lines[b]!, lines[a]!];
    const reordered = lines.join("\n");
    expect(reordered).not.toBe(afterChange);
    expect(compareNodeConfigs([{ nodeId: "a", text: afterChange }, { nodeId: "b", text: reordered }])).toEqual([]);
  });

  it("does count a reordering inside a proxy, whose rules are order-sensitive", () => {
    const lines = afterChange.split("\n");
    const first = lines.findIndex((l) => l === "  balance roundrobin");
    const server = lines.findIndex((l, i) => i > first && l.startsWith("  server web1 web1:8080 check"));
    expect(first).toBeGreaterThan(-1);
    expect(server).toBeGreaterThan(first);
    [lines[first], lines[server]] = [lines[server]!, lines[first]!];
    const found = compareNodeConfigs([{ nodeId: "a", text: afterChange }, { nodeId: "b", text: lines.join("\n") }]);
    expect(found.map((d) => d.section)).toContain("backend trial_test");
  });
});

describe("marking the lines that differ", () => {
  const changed = (a: string, b: string, section: string) => compareNodeConfigs([{ nodeId: "a", text: a }, { nodeId: "b", text: b }]).find((d) => d.section === section)!.nodes.map((n) => n.changed.map((i) => n.lines[i]));

  it("marks a line one node has and the other does not, and a line written differently", () => {
    const a = "backend web\n  balance roundrobin\n  server w1 10.0.0.1:80\n  server w2 10.0.0.2:80\n";
    const b = "backend web\n  balance leastconn\n  server w1 10.0.0.1:80\n";
    expect(changed(a, b, "backend web")).toEqual([["balance roundrobin", "server w2 10.0.0.2:80"], ["balance leastconn"]]);
  });

  it("marks a moved rule where the order counts, and not where it does not", () => {
    const a = "frontend in\n  http-request deny if x\n  http-request allow if y\n";
    const b = "frontend in\n  http-request allow if y\n  http-request deny if x\n";
    expect(changed(a, b, "frontend in").map((l) => l.length)).toEqual([1, 1]);
    const one = "global\n  daemon\n  master-worker\n  maxconn 10\n";
    const two = "global\n  master-worker\n  daemon\n  maxconn 20\n";
    expect(changed(one, two, "global")).toEqual([["maxconn 10"], ["maxconn 20"]]);
  });
});
