import { describe, expect, it } from "vitest";
import { propresenterNowShowing } from "@lampstand/shared";

describe("propresenterNowShowing", () => {
  it("reads the shapes ProPresenter 21 sends", () => {
    const status = {
      slide: { current: { text: "When all I see is the battle\nYou see my victory", notes: "C", uuid: "37533d23" }, next: { text: "x", uuid: "535e" } },
      presentation: { presentation: { id: { uuid: "60693093", name: "Battle Belongs", index: 0 }, groups: [] } },
    };
    expect(propresenterNowShowing(status)).toEqual({ presentation: "Battle Belongs", slideText: "When all I see is the battle\nYou see my victory" });
  });
  it("tells nothing showing from a slide with no text", () => {
    expect(propresenterNowShowing({ slide: { current: null, next: null }, presentation: { presentation: null } })).toEqual({ presentation: null, slideText: null });
    expect(propresenterNowShowing({ slide: { current: { text: "", uuid: "a" } }, presentation: null }).slideText).toBe("");
    expect(propresenterNowShowing(null)).toEqual({ presentation: null, slideText: null });
  });
});
