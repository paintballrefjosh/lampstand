"use client";

import { useEffect, useState } from "react";
import { parseTemperatureUnit, type TemperatureUnit } from "@lampstand/shared";

/**
 * The site's temperature unit for a client page. Starts at Celsius (what the server stores) and switches once the
 * site setting is read; a failed read leaves Celsius.
 */
export function useTemperatureUnit(): TemperatureUnit {
  const [unit, setUnit] = useState<TemperatureUnit>("C");
  useEffect(() => {
    let live = true;
    fetch("/api/settings/public", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ temperatureUnit?: unknown }>) : null))
      .then((j) => {
        if (live && j) setUnit(parseTemperatureUnit(j.temperatureUnit));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return unit;
}
