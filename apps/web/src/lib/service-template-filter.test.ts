import { describe, expect, it } from "vitest";
import { filterServiceTemplates } from "./service-template-filter";

const T = [
  { key: "mdadm", name: "Linux software RAID (mdadm)", description: "Array state of the md devices" },
  { key: "nginx", name: "nginx", description: "Web server status and requests" },
  { key: "json-value", name: "JSON endpoint (one number)", description: null },
  { key: "raid-custom", name: "Storage check", description: "Hardware RAID controller" },
];

describe("filterServiceTemplates", () => {
  it("shows everything for an empty or blank search, in the order given", () => {
    expect(filterServiceTemplates(T, "").map((t) => t.key)).toEqual(["mdadm", "nginx", "json-value", "raid-custom"]);
    expect(filterServiceTemplates(T, "   ").length).toBe(4);
  });

  it("matches the description, so raid finds mdadm", () => {
    expect(filterServiceTemplates(T, "raid").map((t) => t.key)).toEqual(["mdadm", "raid-custom"]);
  });

  it("puts a name match before a description-only match", () => {
    expect(filterServiceTemplates(T, "raid").map((t) => t.key)[0]).toBe("mdadm");
    const r = filterServiceTemplates(T, "server");
    expect(r.map((t) => t.key)).toEqual(["nginx"]);
  });

  it("requires every word, ignores case, and returns nothing when no template matches", () => {
    expect(filterServiceTemplates(T, "WEB status").map((t) => t.key)).toEqual(["nginx"]);
    expect(filterServiceTemplates(T, "web mdadm")).toEqual([]);
    expect(filterServiceTemplates(T, "zzz")).toEqual([]);
  });

  it("copes with a template without a description", () => {
    expect(filterServiceTemplates(T, "number").map((t) => t.key)).toEqual(["json-value"]);
  });
});
