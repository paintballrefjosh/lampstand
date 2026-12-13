import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as shared from "@lampstand/shared";
import {
  backupScheduleUpdateSchema,
  partialUpdate,
  updateCameraSchema,
  updateCiscoSwitchSchema,
  updateInfraTargetSchema,
  updateMonitorSchema,
  updateRackSchema,
  updateServiceSchema,
} from "@lampstand/shared";

/** Unwrap the wrappers that keep a default reachable: optional, nullable, readonly. */
function hasDefault(t: z.core.$ZodType): boolean {
  if (t instanceof z.ZodDefault || t instanceof z.ZodPrefault) return true;
  if (t instanceof z.ZodOptional || t instanceof z.ZodNullable || t instanceof z.ZodReadonly) return hasDefault(t.unwrap() as z.core.$ZodType);
  return false;
}

/** The object inside a refined or piped schema, if any. */
function objectOf(t: unknown): z.ZodObject | null {
  if (t instanceof z.ZodObject) return t;
  if (t instanceof z.ZodPipe) return objectOf(t.in);
  return null;
}

/**
 * Updates that send the whole record (every field required) rather than a patch: a default there is the value of a field
 * the form leaves blank or of a one-off switch, as it was before Zod 4. Add one only with that reason.
 */
const REPLACES_WHOLE: Record<string, string> = {
  dnsRecordUpdateSchema: "name, data and TTL are required; a blank comment and the PTR switches default as on create",
};

describe("update schemas never fill in defaults", () => {
  // Since Zod 4 a default applies inside .optional()/.partial(): a PATCH that left a field out stored its default
  // (pausing a monitor emptied its options; switching a backup schedule off set its keep count back to 7).
  const updates = Object.entries(shared).filter(
    ([name]) => /^update[A-Z]|UpdateSchema$/.test(name) && name.endsWith("Schema") && !(name in REPLACES_WHOLE),
  );

  it("finds the update schemas", () => {
    expect(updates.length).toBeGreaterThan(20);
  });

  it.each(updates)("%s has no field with a default", (_name, schema) => {
    const obj = objectOf(schema);
    if (!obj) return;
    const withDefault = Object.entries(obj.shape)
      .filter(([, t]) => hasDefault(t as z.core.$ZodType))
      .map(([k]) => k);
    expect(withDefault).toEqual([]);
  });

  it("an edit that names one field yields only that field", () => {
    expect(updateMonitorSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(updateInfraTargetSchema.parse({ name: "x" })).toEqual({ name: "x" });
    expect(backupScheduleUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(updateRackSchema.parse({ name: "Rack 2" })).toEqual({ name: "Rack 2" });
    expect(updateServiceSchema.parse({ name: "Sunday" })).toEqual({ name: "Sunday" });
    expect(updateCameraSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(updateCiscoSwitchSchema.parse({ alertPrefs: { deviceOffline: true } })).toEqual({ alertPrefs: { deviceOffline: true } });
  });

  it("still refuses unknown keys where the create schema was strict", () => {
    expect(backupScheduleUpdateSchema.safeParse({ nope: 1 }).success).toBe(false);
  });
});

describe("partialUpdate", () => {
  const create = z.object({ name: z.string(), keep: z.number().default(7), on: z.boolean().prefault(true), note: z.string().optional() }).strict();
  const update = partialUpdate(create);

  it("makes every field optional and leaves out what was not sent", () => {
    expect(update.parse({})).toEqual({});
    expect(update.parse({ keep: 3 })).toEqual({ keep: 3 });
  });

  it("still checks the values that are sent, and keeps .strict()", () => {
    expect(update.safeParse({ keep: "x" }).success).toBe(false);
    expect(update.safeParse({ other: 1 }).success).toBe(false);
  });

  it("leaves the create schema's defaults alone", () => {
    expect(create.parse({ name: "a" })).toEqual({ name: "a", keep: 7, on: true });
  });
});
