import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../../..");
const used = (image: string): string[] => {
  const files = execFileSync("git", ["ls-files", "infra", "scripts", "tests", ".github"], { cwd: root, encoding: "utf8" }).trim().split("\n");
  const tag = new RegExp(`(?<![\\w/-])${image}:([\\w.-]+)`, "g");
  return files.filter((f) => /\.(ya?ml|sh)$/.test(f)).flatMap((f) => [...readFileSync(join(root, f), "utf8").matchAll(tag)].map((m) => m[1]!));
};

/** The third-party images the stack runs: one exact version each, the same in development, production, the scripts and the tests. */
describe("pinned images", () => {
  it.each(["cockroachdb/cockroach", "getmeili/meilisearch"])("%s has one exact version everywhere", (image) => {
    const tags = [...new Set(used(image))];
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatch(/^v\d+\.\d+\.\d+$/);
  });

  it("the proxy is the same exact version in development and production", () => {
    const tags = ["docker-compose.yml", "docker-compose.prod.yml"].map((f) => /image: caddy:(\S+)/.exec(readFileSync(join(root, "infra", f), "utf8"))?.[1]);
    expect(tags[0]).toMatch(/^\d+\.\d+\.\d+-alpine$/);
    expect(tags[1]).toBe(tags[0]);
  });

  it("CockroachDB stays on the last release a cluster may run without a license key", () => {
    // From v24.2.5 on, a cluster without a key is slowed to 5 transactions at a time (.claude/rules/cluster.md).
    expect(used("cockroachdb/cockroach")[0]).toBe("v24.2.4");
  });
});
