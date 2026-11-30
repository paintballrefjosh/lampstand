import { describe, expect, it } from "vitest";
import {
  formatTemperature,
  parseTemperatureUnit,
  temperatureUnitSymbol,
  toDisplayDelta,
  toDisplayTemperature,
} from "@lampstand/shared";

describe("parseTemperatureUnit", () => {
  it("reads F and falls back to Celsius for anything else", () => {
    expect(parseTemperatureUnit("F")).toBe("F");
    expect(parseTemperatureUnit("C")).toBe("C");
    expect(parseTemperatureUnit(undefined)).toBe("C");
    expect(parseTemperatureUnit(null)).toBe("C");
    expect(parseTemperatureUnit("f")).toBe("C");
    expect(parseTemperatureUnit("K")).toBe("C");
  });
});

describe("toDisplayTemperature", () => {
  it("leaves Celsius alone", () => {
    expect(toDisplayTemperature(21.5, "C")).toBe(21.5);
  });

  it("converts to Fahrenheit with the +32 offset", () => {
    expect(toDisplayTemperature(0, "F")).toBe(32);
    expect(toDisplayTemperature(100, "F")).toBe(212);
    expect(toDisplayTemperature(-40, "F")).toBe(-40);
    expect(toDisplayTemperature(80, "F")).toBeCloseTo(176, 10);
  });
});

describe("toDisplayDelta", () => {
  it("converts a difference without the offset", () => {
    expect(toDisplayDelta(10, "F")).toBeCloseTo(18, 10);
    expect(toDisplayDelta(-5, "F")).toBeCloseTo(-9, 10);
    expect(toDisplayDelta(10, "C")).toBe(10);
  });

  it("is not the same as converting the two readings", () => {
    // 20 C and 30 C are 10 C apart, which is 18 F apart: the difference of the two converted readings, with the
    // offsets cancelling out.
    expect(toDisplayDelta(10, "F")).toBeCloseTo(toDisplayTemperature(30, "F") - toDisplayTemperature(20, "F"), 10);
    expect(toDisplayDelta(0, "F")).toBe(0);
  });
});

describe("formatTemperature", () => {
  it("shows whole degrees with the unit symbol", () => {
    expect(formatTemperature(21.4, "C")).toBe("21°C");
    expect(formatTemperature(21.6, "C")).toBe("22°C");
    expect(formatTemperature(80, "F")).toBe("176°F");
    expect(formatTemperature(37.5, "F")).toBe("100°F");
  });
});

describe("temperatureUnitSymbol", () => {
  it("gives the degree sign with the unit", () => {
    expect(temperatureUnitSymbol("C")).toBe("°C");
    expect(temperatureUnitSymbol("F")).toBe("°F");
  });
});
