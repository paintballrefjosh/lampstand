import { describe, expect, it } from "vitest";
import { UPGRADE_PROTOCOL, planUpgrade, type UpgradeAgentReport, type UpgradeNode } from "@lampstand/shared";

const REPO = "https://github.com/o/r";
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const target = { commit: NEW, version: "v9.1", ciChecked: true, commits: 2, migrations: 1, newSettings: [], infraChanged: false, images: "build" as const };

const report = (p: Partial<UpgradeAgentReport> = {}): UpgradeAgentReport => ({
  protocol: UPGRADE_PROTOCOL,
  checkedAt: "2026-12-16T00:00:00Z",
  origin: REPO,
  head: OLD,
  dirty: null,
  freeMb: 9000,
  rollbackTo: null,
  target,
  error: null,
  ...p,
});
const node = (nodeId: string, p: Partial<UpgradeAgentReport> = {}, n: Partial<UpgradeNode> = {}): UpgradeNode => ({ nodeId, live: true, updater: true, report: report(p), ...n });
const done = { head: NEW, target: null, rollbackTo: { commit: OLD, version: "v9.0" } };
const ids = (nodes: UpgradeNode[]) => planUpgrade(nodes, REPO).blockers.map((b) => b.id);

describe("planUpgrade", () => {
  it("upgrades every node in a fixed order", () => {
    const plan = planUpgrade([node("c"), node("a"), node("b")], REPO);
    expect(plan.blockers).toEqual([]);
    expect(plan.target?.commit).toBe(NEW);
    expect(plan.upgrade).toEqual(["a", "b", "c"]);
  });

  it("leaves out a node that is already there", () => {
    expect(planUpgrade([node("a", done), node("b")], REPO).upgrade).toEqual(["b"]);
  });

  it("includes a node where the last upgrade stopped half way, though it has the commit checked out", () => {
    const left = { head: NEW, unfinished: true, target: { ...target, commits: 2 } };
    const plan = planUpgrade([node("a", left), node("b")], REPO);
    expect(plan.upgrade).toEqual(["a", "b"]);
    expect(plan.unfinished).toEqual(["a"]);
  });

  it("is off only when no node has an updater", () => {
    const off = { updater: false, report: null };
    expect(ids([node("a", {}, off), node("b", {}, off)])).toEqual(["off"]);
    expect(ids([node("a"), node("b", {}, off)])).toEqual(["off:b"]);
  });

  it("needs every node to take part, with an updater that can wait its turn", () => {
    expect(ids([node("a"), node("b", {}, { live: false })])).toEqual(["down:b"]);
    expect(ids([node("a"), node("b", {}, { report: null })])).toEqual(["starting:b"]);
    expect(ids([node("a"), node("b", { protocol: undefined })])).toEqual(["old:b"]);
    // Alone, an older updater has nobody to wait for.
    expect(ids([node("main", { protocol: undefined })])).toEqual([]);
  });

  it("names the node that stands in the way", () => {
    const plan = planUpgrade([node("a"), node("b", { dirty: " M x", freeMb: 10, origin: "https://github.com/o/fork" })], REPO);
    expect(plan.blockers.map((b) => b.id)).toEqual(["origin:b", "dirty:b", "disk:b"]);
    expect(plan.blockers[0]!.fix).toContain("git remote set-url origin");
    expect(planUpgrade([node("main", { dirty: " M x" })], REPO).blockers[0]!.id).toBe("dirty");
  });

  it("waits while the nodes see different newest versions", () => {
    const plan = planUpgrade([node("a"), node("b", { target: { ...target, commit: "c".repeat(40) } })], REPO);
    expect(plan.blockers.map((b) => b.id)).toEqual(["differ"]);
    expect(plan.target).toBeNull();
  });

  it("goes back last node first, and only on nodes that were upgraded", () => {
    const plan = planUpgrade([node("a", done), node("b", done), node("c")], REPO);
    expect(plan.rollbackTo?.commit).toBe(OLD);
    expect(plan.rollback).toEqual(["b", "a"]);
  });

  it("offers no way back when the nodes came from different versions", () => {
    const plan = planUpgrade([node("a", done), node("b", { ...done, rollbackTo: { commit: "c".repeat(40), version: null } })], REPO);
    expect(plan.rollbackTo).toBeNull();
    expect(plan.rollback).toEqual([]);
  });
});
