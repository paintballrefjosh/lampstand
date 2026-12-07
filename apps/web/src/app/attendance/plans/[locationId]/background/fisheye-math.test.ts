import { describe, expect, it } from "vitest";
import { fisheyeRingFraction } from "./fisheye-math";

describe("fisheyeRingFraction", () => {
  it("is the share of the radius an angle reaches", () => {
    expect(fisheyeRingFraction({ lens: "equidistant", fovDeg: 180, maxAngleDeg: 45 })).toBeCloseTo(0.5, 5);
    expect(fisheyeRingFraction({ lens: "equidistant", fovDeg: 180, maxAngleDeg: 85 })).toBeCloseTo(85 / 90, 5);
  });
  it("differs by lens and never passes the edge", () => {
    const eq = fisheyeRingFraction({ lens: "equisolid", fovDeg: 180, maxAngleDeg: 45 });
    const st = fisheyeRingFraction({ lens: "stereographic", fovDeg: 180, maxAngleDeg: 45 });
    expect(eq).not.toBeCloseTo(st, 2);
    expect(fisheyeRingFraction({ lens: "equidistant", fovDeg: 120, maxAngleDeg: 85 })).toBe(1);
  });
});
