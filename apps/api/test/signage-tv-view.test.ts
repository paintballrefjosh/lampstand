import { describe, expect, it } from "vitest";
import { screenTvView } from "@lampstand/shared";

const base = { enabled: true, powerNow: "unmanaged" as const, tvControl: "cec", silentWhenOff: false, hasPi: true, piOnline: true, reading: null };

describe("screenTvView", () => {
  it("is off when the screen is switched off in the dashboard", () => {
    expect(screenTvView({ ...base, enabled: false, reading: { power: "on" } })).toEqual({ state: "off", reason: "Switched off in the dashboard" });
  });
  it("believes the TV over the schedule", () => {
    expect(screenTvView({ ...base, reading: { power: "standby" } }).state).toBe("off");
    expect(screenTvView({ ...base, powerNow: "off", reading: { power: "on" } }).state).toBe("on");
  });
  it("falls back to the schedule when the TV gives no reading", () => {
    expect(screenTvView({ ...base, powerNow: "off", reading: { power: "unknown" } }).state).toBe("off");
    expect(screenTvView({ ...base, powerNow: "on", reading: { power: "unknown" } }).state).toBe("unknown");
    expect(screenTvView({ ...base, reading: null }).state).toBe("unknown");
  });
  it("treats no answer as off for a TV that is silent when off, but never overrides an answer", () => {
    expect(screenTvView({ ...base, silentWhenOff: true, reading: { power: "unknown" } }).state).toBe("off");
    expect(screenTvView({ ...base, silentWhenOff: true, reading: { power: "on" } }).state).toBe("on");
  });
  it("does not guess when the Pi is not answering, except from the schedule", () => {
    const gone = { ...base, piOnline: false, silentWhenOff: true, reading: null };
    expect(screenTvView(gone).state).toBe("unknown");
    expect(screenTvView({ ...gone, powerNow: "off" }).state).toBe("off");
  });
  it("says nothing about a screen with no Pi or no TV control", () => {
    expect(screenTvView({ ...base, hasPi: false })).toEqual({ state: "unknown", reason: "" });
    expect(screenTvView({ ...base, tvControl: "none", silentWhenOff: true })).toEqual({ state: "unknown", reason: "" });
  });
});
