import { describe, expect, it } from "vitest";
import { HOST_DOWN_RULE_ID } from "@lampstand/shared";
import { HOST_DOWN_AFTER_MS, stepHostReachability, withHostEntry } from "../src/infra/host-reachability";

const T0 = new Date("2026-12-26T10:00:00Z");
const after = (ms: number) => new Date(T0.getTime() + ms);
const down = { ok: false, restart: false };
const up = { ok: true, restart: false };

describe("stepHostReachability", () => {
  it("waits before telling anyone, then opens once", () => {
    const first = stepHostReachability(undefined, down, T0);
    expect(first.action).toBeNull();
    expect(first.entry?.breachingSince).toBe(T0.toISOString());
    expect(stepHostReachability(first.entry!, down, after(HOST_DOWN_AFTER_MS - 1)).action).toBeNull();
    expect(stepHostReachability(first.entry!, down, after(HOST_DOWN_AFTER_MS)).action).toBe("open");
    const open = { ...first.entry!, open: true, incidentId: "i" };
    expect(stepHostReachability(open, down, after(HOST_DOWN_AFTER_MS * 9))).toEqual({ entry: open, action: null });
  });

  it("says nothing about a short gap, and resolves an open one", () => {
    const first = stepHostReachability(undefined, down, T0).entry!;
    expect(stepHostReachability(first, up, after(1000))).toEqual({ entry: null, action: null });
    expect(stepHostReachability({ ...first, open: true }, up, after(1000))).toEqual({ entry: null, action: "resolve" });
  });

  it("does not count time from before monitoring was switched back on", () => {
    const old = stepHostReachability(undefined, down, T0).entry!;
    const r = stepHostReachability(old, { ok: false, restart: true }, after(86_400_000));
    expect(r.action).toBeNull();
    expect(r.entry?.breachingSince).toBe(after(86_400_000).toISOString());
  });
});

it("withHostEntry leaves the threshold rules alone", () => {
  const cpu = { breachingSince: null, open: true, incidentId: "c" };
  const host = { breachingSince: "x", open: false, incidentId: null };
  expect(withHostEntry({ cpu }, host)).toEqual({ cpu, [HOST_DOWN_RULE_ID]: host });
  expect(withHostEntry({ cpu, [HOST_DOWN_RULE_ID]: host }, null)).toEqual({ cpu });
});
