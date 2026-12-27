import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The bundled CockroachDB has no password, so only the services that hold its address may share a network with it
 * (infra/docker-compose*.yml, `database`). A new service that needs the database is added to HAS_THE_DATABASE on purpose.
 */
const HAS_THE_DATABASE = ["api", "web", "monitor", "updater"];

function networksOf(file: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let service = "";
  let base: string[] = [];
  let inBase = false;
  for (const line of readFileSync(join(__dirname, "../../../infra", file), "utf8").split("\n")) {
    const top = /^([a-z-]+):/.exec(line)?.[1];
    if (top) [service, inBase] = ["", top === "x-cockroach-base"];
    const name = /^ {2}([a-z0-9-]+):\s*$/.exec(line)?.[1];
    if (name && !inBase) service = name;
    const nets = /^\s+networks: \[(.+)\]/.exec(line)?.[1]?.split(",").map((n) => n.trim());
    if (nets && inBase) base = nets;
    else if (nets && service) out.set(service, nets);
    if (service && /<<: \*cockroach-base/.test(line)) out.set(service, base);
  }
  return out;
}

describe.each(["docker-compose.yml", "docker-compose.prod.yml"])("who can reach the bundled database: %s", (file) => {
  const nets = networksOf(file);
  const isDb = (s: string) => s.startsWith("cockroach");

  it("reads the file", () => expect([...nets.keys()]).toEqual(expect.arrayContaining(["proxy", "api", "cockroach-1", "garage", "vision", "meilisearch"])));

  it("only the application shares a network with it", () => {
    const db = new Set([...nets].filter(([s]) => isDb(s)).flatMap(([, n]) => n));
    expect([...db]).toEqual(["database"]);
    const others = [...nets].filter(([s, n]) => !isDb(s) && n.some((x) => db.has(x))).map(([s]) => s);
    expect(others.sort()).toEqual([...HAS_THE_DATABASE].sort());
  });
});
