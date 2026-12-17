import { describe, expect, it, vi } from "vitest";

const resources = [
  { type: "storage", node: "pve1", storage: "backups", disk: 950, maxdisk: 1000 },
  { type: "storage", node: "pve1", storage: "local-zfs", disk: 400, maxdisk: 1000 },
];

vi.mock("undici", () => ({
  Agent: class {
    close() {
      return Promise.resolve();
    }
  },
  fetch: (url: string) => Promise.resolve({ ok: true, json: () => Promise.resolve({ data: url.endsWith("/cluster/resources") ? resources : [] }) }),
}));

const { collectProxmox } = await import("../src/infra/collectors/proxmox");

const collect = (ignoredMounts: string[]) =>
  collectProxmox({
    targetId: "t",
    host: "pve.example",
    options: { ignoredMounts },
    credential: { authType: "token", username: "u@pve!t", secret: "s", extra: null, caCert: null },
    knownHostKey: null,
    prev: null,
  });

describe("Proxmox storage pools", () => {
  it("takes the fullest pool as the host's disk figure", async () => {
    const r = await collect([]);
    expect(r.target.diskPctMax).toBe(95);
    expect(r.target.metrics.busiestFs).toMatchObject({ mount: "pve1:backups" });
  });

  it("leaves an ignored pool out of it but still lists the pool", async () => {
    const r = await collect(["pve1:backups"]);
    expect(r.target.diskPctMax).toBe(40);
    expect(r.target.metrics.busiestFs).toMatchObject({ mount: "pve1:local-zfs" });
    expect(r.entities.filter((e) => e.entityKind === "storage")).toHaveLength(2);
  });
});
