import { z } from "zod";

type Bare<T> = T extends z.ZodDefault<infer I> ? Bare<I> : T extends z.ZodPrefault<infer I> ? Bare<I> : T;
type BareShape<S extends z.core.$ZodShape> = { [K in keyof S]: Bare<S[K]> };

function bare(t: z.core.$ZodType): z.core.$ZodType {
  if (t instanceof z.ZodDefault || t instanceof z.ZodPrefault) return bare(t.unwrap() as z.core.$ZodType);
  return t;
}

/**
 * The update (PATCH) form of a create schema: every field optional, and a field that is left out stays out.
 *
 * Use this, never `.partial()`, for an update. Since Zod 4 a `.default()` still applies inside `.optional()` and `.partial()`,
 * so `create.partial()` turned `{ name }` into `{ name, enabled: true, keep: 7, options: {}, ... }` and every partial edit
 * quietly reset the stored values of the fields it did not mention (zod 4 arrived 2026-12-09; found 2026-12-13). This
 * removes each top-level field's default first. The object's own settings (`.strict()`) are kept. A hand-written update
 * schema writes `field.unwrap().optional()` for a field that carries a default. Test: `update-schemas.test.ts`.
 */
export function partialUpdate<S extends z.core.$ZodShape, C extends z.core.$ZodObjectConfig>(schema: z.ZodObject<S, C>) {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, bare(v)])) as BareShape<S>;
  return schema.extend(shape).partial();
}
