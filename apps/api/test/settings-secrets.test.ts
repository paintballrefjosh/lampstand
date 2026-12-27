import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { KNOWN_SETTINGS, PERMISSIONS } from "@lampstand/shared";
import { SettingsController } from "../src/settings/settings.controller";
import { presentValue, SECRET_PLACEHOLDER } from "../src/settings/present-value";
import { UsersController } from "../src/users/users.controller";
import { GroupsController } from "../src/groups/groups.controller";
import { AuthTokensController } from "../src/auth-tokens/auth-tokens.controller";
import { SESSION_ONLY_KEY } from "../src/auth/session-only.decorator";
import { IS_PUBLIC_KEY } from "../src/auth/public.decorator";
import { UnifiService } from "../src/unifi/unifi.service";
import { DnsService } from "../src/dns/dns.service";
import { MailerService } from "../src/mailer/mailer.service";

const admin = { id: "a", permissions: [PERMISSIONS.SITE_ADMIN] } as never;

describe("a saved secret is never returned", () => {
  it("masks every secret in the catalog, and keys the catalog does not know", () => {
    for (const s of KNOWN_SETTINGS.filter((k) => k.type === "secret")) expect(presentValue(s.key, "hunter2"), s.key).toBe(SECRET_PLACEHOLDER);
    expect(presentValue("old.provider.key", "hunter2")).toBe(SECRET_PLACEHOLDER);
    expect(presentValue("smtp.password", "")).toBeNull();
    expect(presentValue("site.name", "Grace")).toBe("Grace");
  });

  it("holds for a site admin on both read routes, and writing the placeholder back changes nothing", async () => {
    const set = vi.fn();
    const c = new SettingsController({ list: async () => [{ key: "smtp.password", value: "hunter2" }], get: async () => "hunter2", set } as never);
    expect(JSON.stringify(await c.list(admin))).not.toContain("hunter2");
    expect(await c.getOne("smtp.password", admin)).toEqual({ key: "smtp.password", value: SECRET_PLACEHOLDER });
    await c.set("smtp.password", { value: SECRET_PLACEHOLDER }, admin);
    expect(set).not.toHaveBeenCalled();
    await c.set("smtp.password", { value: "new" }, admin);
    expect(set).toHaveBeenCalledWith("smtp.password", "new", "a");
  });
});

describe("a connection test sends the saved secret to the saved address only", () => {
  const stub = (cls: { prototype: object }, stored: object) => {
    const s = Object.create(cls.prototype) as { testConnection(o: object): Promise<{ ok: boolean; message: string }> };
    const load = async () => stored;
    return Object.assign(s, { config: load, loadConfig: load });
  };
  it.each([
    ["unifi", stub(UnifiService, { baseUrl: "https://10.0.0.1", apiKey: "k", siteId: "default", verifyTls: false }), { baseUrl: "https://192.0.2.1" }],
    ["dns", stub(DnsService, { baseUrl: "https://10.0.0.1", apiToken: "k", verifyTls: false }), { baseUrl: "https://192.0.2.1" }],
    ["smtp", stub(MailerService, { host: "mail.example.org", port: 25, username: "u", password: "k", secure: false }), { host: "192.0.2.1" }],
  ])("%s", async (_n, service, other) => {
    const r = await service.testConnection(other);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/only sent to the saved/);
  });
});

describe("routes an API token could use to outlive its own revocation need a session", () => {
  it.each([UsersController, GroupsController, SettingsController, AuthTokensController])("%o", (controller) => {
    const proto = controller.prototype as unknown as Record<string, object>;
    const writes = Object.getOwnPropertyNames(proto).filter((n) => {
      const method = Reflect.getMetadata(METHOD_METADATA, proto[n]!) as RequestMethod | undefined;
      return method !== undefined && method !== RequestMethod.GET && !Reflect.getMetadata(IS_PUBLIC_KEY, proto[n]!);
    });
    expect(writes.length).toBeGreaterThan(0);
    for (const n of writes) expect(Reflect.getMetadata(SESSION_ONLY_KEY, proto[n]!), n).toBe(true);
  });
});
