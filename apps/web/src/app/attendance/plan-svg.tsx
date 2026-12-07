"use client";

import type { ReactNode } from "react";
import { PLAN_OBJECT_DEFAULTS, type AttendancePlan, type CountBox, type PlanObject, type PlanObjectType, type PlanPoint } from "@lampstand/shared";

/** Default color of each kind of object (fill; the outline is always the current text color so both themes read). */
export const OBJECT_COLORS: Record<PlanObjectType, string> = {
  rectangle: "#94a3b8",
  ellipse: "#94a3b8",
  line: "#64748b",
  polyline: "#64748b",
  stage: "#a78bfa",
  booth: "#38bdf8",
  table: "#d6a77a",
  chair: "#86a8c8",
  "chair-row": "#86a8c8",
  person: "#f59e0b",
  label: "#64748b",
};

export function imageUrl(plan: Pick<AttendancePlan, "locationId" | "imageVersion">): string {
  return `/api/attendance/plans/${plan.locationId}/image?v=${encodeURIComponent(plan.imageVersion ?? "")}`;
}

/** One drawn object, in feet, rotated about its center. No interaction: the editor adds its own handles on top. */
export function PlanObjectShape({ o }: { o: PlanObject }) {
  const fill = o.color ?? OBJECT_COLORS[o.type];
  const common = { fill, fillOpacity: 0.45, stroke: "currentColor", strokeOpacity: 0.7, strokeWidth: 0.05, vectorEffect: "non-scaling-stroke" as const };
  const w = o.widthFt;
  const d = o.depthFt;
  let body: ReactNode;
  switch (o.type) {
    case "ellipse":
      body = <ellipse rx={w / 2} ry={d / 2} {...common} />;
      break;
    case "line":
    case "polyline":
      body = <polyline points={(o.points ?? []).map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={o.color ?? "currentColor"} strokeOpacity={0.8} strokeWidth={Math.max(0.08, 2)} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />;
      break;
    case "stage":
      body = (
        <>
          <rect x={-w / 2} y={-d / 2} width={w} height={d} {...common} fillOpacity={0.35} />
          {!o.name ? <text y={0} textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(d * 0.35, w * 0.12, 1.2)} fill="currentColor" opacity={0.55}>STAGE</text> : null}
        </>
      );
      break;
    case "booth":
      body = (
        <>
          <rect x={-w / 2} y={-d / 2} width={w} height={d} {...common} strokeDasharray="6 4" />
          {!o.name ? <text textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(d * 0.3, w * 0.1, 0.5)} fill="currentColor" opacity={0.6}>Tech booth</text> : null}
        </>
      );
      break;
    case "table":
      body = <rect x={-w / 2} y={-d / 2} width={w} height={d} rx={Math.min(w, d) * 0.12} {...common} />;
      break;
    case "chair":
      body = <Chair w={w} d={d} common={common} />;
      break;
    case "chair-row": {
      const n = o.count ?? 8;
      const sp = o.spacingFt ?? 1.8;
      const size = Math.min(d, sp * 0.88);
      body = (
        <>
          {Array.from({ length: n }, (_, i) => (
            <g key={i} transform={`translate(${(i - (n - 1) / 2) * sp} 0)`}>
              <Chair w={size} d={size} common={common} />
            </g>
          ))}
        </>
      );
      break;
    }
    case "person":
      body = (
        <>
          <ellipse rx={w / 2} ry={d * 0.32} cy={d * 0.12} {...common} />
          <circle r={Math.min(w, d) * 0.22} cy={-d * 0.08} {...common} fillOpacity={0.8} />
        </>
      );
      break;
    case "label":
      body = (
        <text textAnchor="middle" dominantBaseline="middle" fontSize={d} fill="currentColor" opacity={0.85} style={{ fontWeight: 600 }}>
          {o.name || "Text"}
        </text>
      );
      break;
    default:
      body = <rect x={-w / 2} y={-d / 2} width={w} height={d} {...common} />;
  }
  const caption = o.name && o.type !== "label" && o.type !== "line" && o.type !== "polyline";
  return (
    <g transform={`translate(${o.x} ${o.y}) rotate(${o.rotationDeg})`}>
      {body}
      {caption ? (
        <text textAnchor="middle" dominantBaseline="middle" fontSize={Math.max(0.25, Math.min(d * 0.35, w / Math.max(o.name.length * 0.7, 3), 0.7))} fill="currentColor" opacity={0.85}>
          {o.name}
        </text>
      ) : null}
    </g>
  );
}

function Chair({ w, d, common }: { w: number; d: number; common: Record<string, unknown> }) {
  return (
    <>
      <rect x={-w / 2} y={-d / 2} width={w} height={d} rx={Math.min(w, d) * 0.2} {...common} />
      <rect x={-w / 2} y={-d / 2} width={w} height={d * 0.22} rx={Math.min(w, d) * 0.1} fill="currentColor" fillOpacity={0.35} />
    </>
  );
}

export function drawOrder(objects: readonly PlanObject[]): PlanObject[] {
  return [...objects].sort((a, b) => a.order - b.order);
}

/** The drawing without any editing: the room, the picture under it and the objects. Boxes are drawn by the caller (they differ per page). */
export function PlanBackdrop({ plan, objects, children }: { plan: Pick<AttendancePlan, "locationId" | "widthFt" | "depthFt" | "hasImage" | "imageVersion" | "imageOpacity"> & { outline?: readonly PlanPoint[] | null }; objects: readonly PlanObject[]; children?: ReactNode }) {
  const outline = plan.outline && plan.outline.length >= 3 ? plan.outline : null;
  const points = outline?.map((p) => `${p.x},${p.y}`).join(" ");
  const clipId = `room-clip-${plan.locationId}`;
  return (
    <>
      {outline ? (
        <>
          <defs>
            <clipPath id={clipId}>
              <polygon points={points} />
            </clipPath>
          </defs>
          {/* What lies outside the walls is shaded; the floor inside is the room. */}
          <path d={`M0 0H${plan.widthFt}V${plan.depthFt}H0Z M${outline.map((p) => `${p.x} ${p.y}`).join(" L")}Z`} fillRule="evenodd" fill="currentColor" fillOpacity={0.14} />
          <polygon points={points} fill="currentColor" fillOpacity={0.04} stroke="currentColor" strokeOpacity={0.5} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </>
      ) : (
        <rect x={0} y={0} width={plan.widthFt} height={plan.depthFt} fill="currentColor" fillOpacity={0.04} stroke="currentColor" strokeOpacity={0.4} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      )}
      {plan.hasImage ? <image href={imageUrl(plan)} x={0} y={0} width={plan.widthFt} height={plan.depthFt} preserveAspectRatio="none" opacity={plan.imageOpacity} clipPath={outline ? `url(#${clipId})` : undefined} /> : null}
      {drawOrder(objects).map((o) => (
        <PlanObjectShape key={o.id} o={o} />
      ))}
      {children}
    </>
  );
}

/** A count box's outline and label, as drawn on the plan. `value` is the number typed or saved, when there is one. */
export function BoxShape({ b, value, selected }: { b: CountBox; value?: number | null; selected?: boolean }) {
  const color = b.color ?? "#2563eb";
  const over = b.capacity !== null && value !== null && value !== undefined && value > b.capacity;
  const size = Math.max(1.1, Math.min(b.widthFt / Math.max(b.label.length * 0.55, 4), b.depthFt * 0.3, 3.6));
  return (
    <g>
      <rect x={b.x - b.widthFt / 2} y={b.y - b.depthFt / 2} width={b.widthFt} height={b.depthFt} rx={0.15} fill={color} fillOpacity={selected ? 0.34 : 0.24} stroke={over ? "#dc2626" : color} strokeWidth={selected ? 3 : 2} strokeDasharray={selected ? undefined : "8 4"} vectorEffect="non-scaling-stroke" />
      <text x={b.x} y={b.y - b.depthFt * 0.1} textAnchor="middle" dominantBaseline="middle" fontSize={size} fill="currentColor" className="plan-halo" style={{ fontWeight: 600 }}>
        {b.label}
      </text>
      {value !== undefined ? (
        <text x={b.x} y={b.y + Math.min(b.depthFt * 0.22, size * 1.1)} textAnchor="middle" dominantBaseline="middle" fontSize={size * 1.5} fill={over ? "#dc2626" : "currentColor"} className="plan-halo" style={{ fontWeight: 700 }}>
          {value === null ? "-" : value}
        </text>
      ) : null}
    </g>
  );
}

export { PLAN_OBJECT_DEFAULTS };
