/**
 * The site's temperature unit (Admin > Settings > Site). Readings are stored and sent in Celsius everywhere; this is
 * applied only where a temperature is shown to a person. An unset or unknown value means Celsius, so an upgrade
 * changes nothing.
 */

export const TEMPERATURE_UNIT_KEY = "site.temperature_unit";
export const TEMPERATURE_UNITS = ["C", "F"] as const;
export type TemperatureUnit = (typeof TEMPERATURE_UNITS)[number];

export function parseTemperatureUnit(value: unknown): TemperatureUnit {
  return value === "F" ? "F" : "C";
}

export function temperatureUnitSymbol(unit: TemperatureUnit): "°C" | "°F" {
  return unit === "F" ? "°F" : "°C";
}

/** A reading in Celsius, as the number to show in `unit`. Use for a value (not a difference: see `toDisplayDelta`). */
export function toDisplayTemperature(celsius: number, unit: TemperatureUnit): number {
  return unit === "F" ? (celsius * 9) / 5 + 32 : celsius;
}

/**
 * A difference between two readings in Celsius, in `unit`. A difference has no offset: 10 C apart is 18 F apart,
 * so the +32 that `toDisplayTemperature` adds must not be added here.
 */
export function toDisplayDelta(deltaCelsius: number, unit: TemperatureUnit): number {
  return unit === "F" ? (deltaCelsius * 9) / 5 : deltaCelsius;
}

/** "21°C" or "70°F", whole degrees. Pass a Celsius reading. */
export function formatTemperature(celsius: number, unit: TemperatureUnit): string {
  return `${Math.round(toDisplayTemperature(celsius, unit))}${temperatureUnitSymbol(unit)}`;
}
