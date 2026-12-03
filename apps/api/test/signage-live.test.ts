import { describe, expect, it } from "vitest";
import { liveStep, parseProPresenterTimers, proPresenterTimerRunning, signageLiveProblem, type LiveMemory } from "@lampstand/shared";

const t = (min: number) => new Date(Date.UTC(2026, 11, 6, 10, min));
const slides: LiveMemory = { target: "slides", timerRunning: false, liveSince: null };
const live: LiveMemory = { target: "live", timerRunning: true, liveSince: t(0) };

describe("liveStep", () => {
  it("takes a first sight of a stopped timer as a baseline, and of a running one as a start", () => {
    expect(liveStep(null, false, t(0), 90)).toEqual({ memory: slides, switchTo: null });
    expect(liveStep(null, true, t(0), 90)).toEqual({ memory: live, switchTo: { target: "live", reason: "timer_started" } });
  });
  it("switches on a change and not again while nothing changes", () => {
    const a = liveStep(slides, true, t(1), 90);
    expect(a.switchTo).toEqual({ target: "live", reason: "timer_started" });
    expect(liveStep(a.memory, true, t(2), 90).switchTo).toBeNull();
    const b = liveStep(a.memory, false, t(30), 90);
    expect(b.switchTo).toEqual({ target: "slides", reason: "timer_stopped" });
    expect(b.memory.liveSince).toBeNull();
    expect(liveStep(b.memory, false, t(31), 90).switchTo).toBeNull();
  });
  it("leaves a person's choice alone while the timer does not change", () => {
    const back: LiveMemory = { target: "slides", timerRunning: true, liveSince: null };
    expect(liveStep(back, true, t(5), 90).switchTo).toBeNull();
    expect(liveStep(back, false, t(6), 90).switchTo).toBeNull(); // already on the slides
    const manual: LiveMemory = { target: "live", timerRunning: false, liveSince: t(0) };
    expect(liveStep(manual, false, t(5), 90).switchTo).toBeNull();
  });
  it("changes nothing when the timer cannot be read, and remembers what it saw", () => {
    const r = liveStep(live, null, t(10), 90);
    expect(r).toEqual({ memory: live, switchTo: null });
    expect(liveStep(r.memory, false, t(11), 90).switchTo?.target).toBe("slides");
  });
  it("returns to the slides at the time limit, even unreadable, and a still-running timer does not take it back", () => {
    expect(liveStep(live, null, t(89), 90).switchTo).toBeNull();
    const r = liveStep(live, null, t(90), 90);
    expect(r.switchTo).toEqual({ target: "slides", reason: "max_time" });
    expect(liveStep(r.memory, true, t(91), 90).switchTo).toBeNull();
    expect(liveStep(live, true, t(600), 0).switchTo).toBeNull();
  });
});

describe("ProPresenter timers", () => {
  it("reads the answer of /v1/timers/current", () => {
    const body = [{ id: { uuid: "0164775b", name: "Lobby TV Live Feed", index: 4 }, time: "00:00:01", state: "running" }, { junk: 1 }];
    expect(parseProPresenterTimers(body)).toEqual([{ uuid: "0164775b", name: "Lobby TV Live Feed", state: "running" }]);
    expect(parseProPresenterTimers({ error: "no" })).toBeNull();
  });
  it("knows which states are running", () => {
    expect(["running", "overrunning", "stopped", "complete", "something new"].map(proPresenterTimerRunning)).toEqual([true, true, false, false, null]);
  });
});

describe("signageLiveProblem", () => {
  const ok = { tvControl: "cec", hdmiInput: "InputHDMI1", liveInput: "InputHDMI2", liveTimerUuid: "x" };
  it("needs TV control and two different inputs", () => {
    expect(signageLiveProblem(ok)).toBeNull();
    expect(signageLiveProblem({ ...ok, liveInput: null, liveTimerUuid: null })).toBeNull();
    for (const bad of [{ liveInput: null }, { tvControl: "none" }, { hdmiInput: null }, { hdmiInput: "InputHDMI2" }]) expect(signageLiveProblem({ ...ok, ...bad })).toBeTruthy();
  });
});
