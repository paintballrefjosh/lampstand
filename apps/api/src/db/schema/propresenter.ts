import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { locations } from "./assets";

/** The ProPresenter computers (docs/propresenter.md). `password_enc` is encrypted and never returned. */
export const propresenters = pgTable("propresenters", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
  host: text("host").notNull(),
  port: integer("port").notNull().default(1025),
  passwordEnc: text("password_enc"),
  locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
