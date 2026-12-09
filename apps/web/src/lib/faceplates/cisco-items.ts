import type { CiscoPortRow } from "@lampstand/shared";
import type { FaceItem } from "@/components/switch-faceplate";
import { slotForPort, type FaceplateLayout } from "./layouts";
import { faceState } from "./face-state";
import { poeProviding, poeSummary } from "../poe";

const MEMBER_RE = /^([A-Za-z]+)(\d+)\/(\d+)\/(\d+)$/;

/** The stack member numbers a switch's ports mention (`Gi2/0/5` is member 2), lowest first. Empty for non-Catalyst names. */
export function stackMembers(ports: ReadonlyArray<{ portId: string }>): number[] {
  const seen = new Set<number>();
  for (const p of ports) {
    const m = MEMBER_RE.exec(p.portId);
    if (m) seen.add(Number(m[2]));
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * Rewrite a port of the chosen stack member to the member-1 name the layouts use (`Gi2/0/5` with member 2 is `Gi1/0/5`).
 * A port of another member is made unmatchable, so it lands in the "other interfaces" strip instead of on top of this one.
 */
function asMemberOne(portId: string, member: number): string {
  const m = MEMBER_RE.exec(portId);
  if (!m) return portId;
  return Number(m[2]) === member ? `${m[1]}1/${m[3]}/${m[4]}` : `member${m[2]}:${portId}`;
}

/**
 * One FaceItem per port, each physical slot used once: an uplink cage can be in the desired config under two names
 * (Gi1/1/1 and Te1/1/1, from whichever module was fitted before), and the one the switch has reported on is the
 * one that is really there. The other joins the "other interfaces" strip, so nothing is hidden.
 */
export function ciscoFaceItems(ports: CiscoPortRow[], layout: FaceplateLayout, member?: number): FaceItem[] {
  // A switch that used to be stack member 2 names its ports Gi2/0/x: show the lowest member it has, or the one chosen.
  const members = stackMembers(ports);
  // A remembered member the switch no longer reports falls back to the lowest one.
  const shown = member !== undefined && members.includes(member) ? member : (members[0] ?? 1);
  const slotOf = (portId: string) => slotForPort(asMemberOne(portId, shown), layout);
  const sorted = [...ports].sort((a, b) => a.portId.localeCompare(b.portId, undefined, { numeric: true }));
  const claimed = new Map<string, CiscoPortRow>();
  for (const p of sorted) {
    const slot = slotOf(p.portId);
    if (slot === null) continue;
    const cur = claimed.get(slot);
    if (!cur || (cur.operStatus === null && p.operStatus !== null)) claimed.set(slot, p);
  }
  return sorted.map((p) => {
    const slot = slotOf(p.portId);
    const fs = faceState(p);
    return {
      id: p.id,
      slot: slot !== null && claimed.get(slot)?.id === p.id ? slot : null,
      label: p.portId,
      state: fs.state,
      stateText: fs.text,
      poe: p.poe && poeProviding(p.poe) ? poeSummary(p.poe) : undefined,
    };
  });
}
