import type { Fisheye } from "@lampstand/shared";

/** Where the "used up to" ring falls, as a fraction of the circle's radius (0 to 1), for the camera's lens model. */
export function fisheyeRingFraction(f: Pick<Fisheye, "lens" | "fovDeg" | "maxAngleDeg">): number {
  const half = (f.fovDeg * Math.PI) / 360;
  const theta = Math.min((f.maxAngleDeg * Math.PI) / 180, half);
  const r = f.lens === "equidistant" ? theta / half : f.lens === "equisolid" ? Math.sin(theta / 2) / Math.sin(half / 2) : Math.tan(theta / 2) / Math.tan(half / 2);
  return Math.max(0, Math.min(1, r));
}
