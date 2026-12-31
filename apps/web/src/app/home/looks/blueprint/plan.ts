/** Drawing helpers for the plan. All units are feet. */

export interface Box {
  x: number;
  y: number;
  width: number;
  depth: number;
}

/** The part of the sheet the rooms cover, with a margin for the revision clouds. */
export function sheetBounds(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.depth));
  const pad = Math.max(6, Math.max(right - x, bottom - y) * 0.05);
  return { x: x - pad, y: y - pad, width: right - x + pad * 2, depth: bottom - y + pad * 2 };
}

/** A drafting "revision cloud": scallops around a room, `bump` feet across. */
export function cloudPath({ x, y, width, depth }: Box, bump: number): string {
  const corners: Array<[number, number]> = [
    [x, y],
    [x + width, y],
    [x + width, y + depth],
    [x, y + depth],
    [x, y],
  ];
  let d = `M ${x} ${y}`;
  for (let side = 0; side < 4; side++) {
    const [ax, ay] = corners[side]!;
    const [bx, by] = corners[side + 1]!;
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / bump));
    const r = +(Math.hypot(bx - ax, by - ay) / n / 2).toFixed(2);
    for (let i = 1; i <= n; i++) d += ` A ${r} ${r} 0 0 1 ${+(ax + ((bx - ax) * i) / n).toFixed(2)} ${+(ay + ((by - ay) * i) / n).toFixed(2)}`;
  }
  return `${d} Z`;
}
