import { pgTable, uuid, jsonb, timestamp, text } from "drizzle-orm/pg-core";
import { users } from "./users";

/**
 * Per-user dashboard layout (Phase 1.6). One row per user — the user is the
 * primary key, so saves are upserts. The layout JSON is an array of placement
 * records that react-grid-layout consumes directly:
 *
 *   [{ tileId: "tickets.summary", x: 0, y: 0, w: 4, h: 3 }, ...]
 *
 * tileId values must match an entry in the TILE_CATALOGUE constant in
 * packages/shared. Unknown ids are ignored by the renderer (forward
 * compatible: removing a tile from the catalogue doesn't break old layouts).
 */
export const dashboardLayouts = pgTable("dashboard_layouts", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  layout: jsonb("layout").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Per-user home page look preference. theme NULL means "use the site default"; sections maps a look
 * id to the optional sections the person has hidden or shown (ids are owned by each look).
 */
export const dashboardPrefs = pgTable("dashboard_prefs", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  theme: text("theme"),
  sections: jsonb("sections").notNull().default({}),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Per-user layout of the infra host page's cards (monitoring/infra/[id]). One row per user, one layout for
 * every host. The layout is an array of card placements (see `infraLayoutSchema` in packages/shared); cards a
 * host has no data for keep their saved entry, so saving from one host never moves another host's cards.
 */
export const infraLayouts = pgTable("infra_layouts", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  layout: jsonb("layout").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
