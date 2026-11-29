import { describe, expect, it } from "vitest";
import {
  domainOf,
  googleSignInDecision,
  isSingleTenant,
  isWorkspaceMember,
  mayLinkByEmail,
  microsoftSignInDecision,
  externalSignInOptions,
} from "@lampstand/shared";

describe("googleSignInDecision", () => {
  it("accepts a verified address", () => {
    expect(googleSignInDecision({ email_verified: true }).ok).toBe(true);
  });
  it("refuses an unverified, missing or non-boolean claim", () => {
    expect(googleSignInDecision({ email_verified: false }).ok).toBe(false);
    expect(googleSignInDecision({}).ok).toBe(false);
    expect(googleSignInDecision({ email_verified: "true" }).ok).toBe(false);
    expect(googleSignInDecision(undefined).ok).toBe(false);
  });
});

describe("isWorkspaceMember", () => {
  const base = { email: "Sam@Church.org", domain: "church.org" };
  it("needs the hd claim to match when it is sent", () => {
    expect(isWorkspaceMember({ ...base, hostedDomain: "church.org" })).toBe(true);
    expect(isWorkspaceMember({ ...base, hostedDomain: "" })).toBe(false);
    expect(isWorkspaceMember({ ...base, hostedDomain: "other.org" })).toBe(false);
  });
  it("falls back to the address when the caller did not send hd (older web build)", () => {
    expect(isWorkspaceMember(base)).toBe(true);
  });
  it("never matches a different address domain or an unset workspace", () => {
    expect(isWorkspaceMember({ email: "x@evil.org", domain: "church.org", hostedDomain: "church.org" })).toBe(false);
    expect(isWorkspaceMember({ email: "x@church.org", domain: "", hostedDomain: "" })).toBe(false);
  });
});

describe("microsoftSignInDecision", () => {
  const upn = (d: string) => ({ preferred_username: `sam@${d}`, email: "sam@church.org" });

  it("refuses a shared endpoint with no allowed domains", () => {
    for (const tenant of ["common", "organizations", "consumers", "Common", ""]) {
      expect(microsoftSignInDecision(upn("church.org"), { tenant, allowedDomains: [] }).ok).toBe(false);
    }
  });
  it("lets a single tenant in without a list", () => {
    expect(microsoftSignInDecision(upn("church.org"), { tenant: "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab", allowedDomains: [] }).ok).toBe(true);
    expect(microsoftSignInDecision(upn("church.org"), { tenant: "church.onmicrosoft.com", allowedDomains: [] }).ok).toBe(true);
  });
  it("judges the list on the user principal name, not on the editable email claim", () => {
    const spoof = { preferred_username: "mallory@evil.example", email: "pastor@church.org" };
    expect(microsoftSignInDecision(spoof, { tenant: "common", allowedDomains: ["church.org"] }).ok).toBe(false);
    expect(microsoftSignInDecision(upn("church.org"), { tenant: "common", allowedDomains: ["church.org"] }).ok).toBe(true);
  });
  it("uses the email claim only for a single tenant with no principal name", () => {
    const emailOnly = { email: "sam@church.org" };
    expect(microsoftSignInDecision(emailOnly, { tenant: "common", allowedDomains: ["church.org"] }).ok).toBe(false);
    expect(microsoftSignInDecision(emailOnly, { tenant: "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab", allowedDomains: ["church.org"] }).ok).toBe(true);
  });
  it("matches the list case-insensitively and ignores blanks", () => {
    expect(microsoftSignInDecision(upn("CHURCH.org"), { tenant: "common", allowedDomains: [" Church.Org ", ""] }).ok).toBe(true);
  });
});

describe("helpers", () => {
  it("domainOf", () => {
    expect(domainOf("a@B.com")).toBe("b.com");
    expect(domainOf("nope")).toBe("");
    expect(domainOf(null)).toBe("");
  });
  it("isSingleTenant", () => {
    expect(isSingleTenant("common")).toBe(false);
    expect(isSingleTenant(undefined)).toBe(false);
    expect(isSingleTenant("contoso.onmicrosoft.com")).toBe(true);
  });
});

describe("mayLinkByEmail", () => {
  it("believes Google's verified address", () => {
    expect(mayLinkByEmail("google")).toBe(true);
  });
  it("believes Microsoft's address only for one named tenant", () => {
    expect(mayLinkByEmail("microsoft-entra-id", { tenant: "5b1c2a1e-0000-4000-8000-000000000000" })).toBe(true);
    expect(mayLinkByEmail("microsoft-entra-id", { tenant: "church.onmicrosoft.com" })).toBe(true);
  });
  it("never links Microsoft by email on a shared endpoint or with no tenant (the nOAuth takeover)", () => {
    for (const tenant of ["common", "organizations", "consumers", "", undefined, null]) {
      expect(mayLinkByEmail("microsoft-entra-id", { tenant })).toBe(false);
    }
    expect(mayLinkByEmail("microsoft-entra-id")).toBe(false);
  });
  it("never links a provider it does not know, including names that collide with object keys", () => {
    for (const p of ["facebook", "github", "", "constructor", "__proto__", "toString"]) {
      expect(mayLinkByEmail(p, { tenant: "x" })).toBe(false);
    }
  });
});

describe("externalSignInOptions", () => {
  const facts = (over: { google?: object; microsoft?: object } = {}) => ({
    google: { enabled: true, workspaceDomain: "", allowExternalWithApproval: false, ...over.google },
    microsoft: { enabled: true, tenant: "contoso.onmicrosoft.com", allowedDomains: [] as string[], ...over.microsoft },
  });
  const usable = (f: ReturnType<typeof facts>, email: string) =>
    externalSignInOptions(f, email).filter((o) => o.problem === null).map((o) => o.provider);

  it("offers only what is switched on", () => {
    expect(usable(facts({ microsoft: { enabled: false } }), "a@example.org")).toEqual(["google"]);
    expect(externalSignInOptions(facts({ google: { enabled: false }, microsoft: { enabled: false } }), "a@example.org")).toEqual([]);
  });

  it("holds a domain-locked Google to its workspace, and not one that admits outsiders", () => {
    const locked = facts({ google: { workspaceDomain: "Church.example" }, microsoft: { enabled: false } });
    expect(usable(locked, "a@church.example")).toEqual(["google"]);
    expect(usable(locked, "a@gmail.com")).toEqual([]);
    const open = facts({ google: { workspaceDomain: "church.example", allowExternalWithApproval: true }, microsoft: { enabled: false } });
    expect(usable(open, "a@gmail.com")).toEqual(["google"]);
  });

  it("offers Microsoft only for one named tenant, within its allowed domains", () => {
    expect(usable(facts({ google: { enabled: false }, microsoft: { tenant: "common", allowedDomains: ["example.org"] } }), "a@example.org")).toEqual([]);
    const one = facts({ google: { enabled: false }, microsoft: { allowedDomains: ["example.org"] } });
    expect(usable(one, "a@example.org")).toEqual(["microsoft-entra-id"]);
    expect(usable(one, "a@other.org")).toEqual([]);
  });

  it("does not judge the domain of a half-typed address", () => {
    expect(usable(facts({ google: { workspaceDomain: "church.example" }, microsoft: { enabled: false } }), "a@chu")).toEqual(["google"]);
  });
});
