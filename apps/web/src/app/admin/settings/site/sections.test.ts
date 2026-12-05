import { describe, expect, it } from "vitest";
import { KNOWN_SETTINGS } from "@lampstand/shared";
import { SITE_SECTIONS, siteSectionSettings } from "./sections";

describe("site settings sections", () => {
  it("shows every site setting on exactly one section", () => {
    const shown = SITE_SECTIONS.flatMap((s) => siteSectionSettings(s).map((k) => k.key));
    const all = KNOWN_SETTINGS.filter((s) => s.category === "site").map((s) => s.key);
    expect([...shown].sort()).toEqual([...all].sort());
  });

  it("claims only keys that are site settings", () => {
    for (const section of SITE_SECTIONS) {
      expect(siteSectionSettings(section).length).toBeGreaterThan(0);
      if (section.slug) expect(siteSectionSettings(section)).toHaveLength(section.keys.length);
    }
  });
});
