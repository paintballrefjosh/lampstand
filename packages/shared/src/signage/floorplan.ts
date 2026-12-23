import { z } from "zod";
import { partialUpdate } from "../schemas/partial-update";

/** The signage floor plan: buildings with floors, a picture under each floor and the screens placed on it (docs/signage.md "Floor plan"). */
export const FLOOR_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** A screen's place on a floor, as fractions (0 to 1) of the picture's width and height, so it holds at any size. */
export const floorPlacementSchema = z.object({ screenId: z.string().uuid(), x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
export type SignageFloorPlacement = z.infer<typeof floorPlacementSchema>;

export const saveFloorPlacementsSchema = z.object({ placements: z.array(floorPlacementSchema).max(500) });
export const createFloorBuildingSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const updateFloorBuildingSchema = partialUpdate(createFloorBuildingSchema);
export const createFloorSchema = z.object({ buildingId: z.string().uuid(), name: z.string().trim().min(1).max(120) });
export const updateFloorSchema = z.object({ name: z.string().trim().min(1).max(120).optional(), position: z.number().int().min(0).max(1000).optional() });

export interface SignageFloor {
  id: string;
  name: string;
  position: number;
  hasImage: boolean;
  imageWidth: number | null;
  imageHeight: number | null;
  /** The picture's id: a replaced picture is a different address, so the page may keep it. */
  imageVersion: string | null;
  placements: SignageFloorPlacement[];
}
export interface SignageFloorBuilding {
  id: string;
  name: string;
  floors: SignageFloor[];
}
export interface SignageFloorPlan {
  buildings: SignageFloorBuilding[];
}

/** Moves a point by `step` of the picture in one direction, kept inside it (the keyboard alternative to dragging). */
export function nudgePlacement(p: { x: number; y: number }, dx: number, dy: number, step = 0.01): { x: number; y: number } {
  const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
  return { x: clamp(p.x + dx * step), y: clamp(p.y + dy * step) };
}

/**
 * Where a newly placed screen goes: the middle, or the nearest spot around it that no other screen covers, so a second one
 * never hides the first. With every spot taken it is the middle again.
 */
export function freePlacement(taken: ReadonlyArray<{ x: number; y: number }>): { x: number; y: number } {
  for (const x of [0.5, 0.25, 0.75]) {
    for (const y of [0.5, 0.62, 0.38, 0.74, 0.26, 0.86, 0.14]) {
      if (!taken.some((p) => Math.abs(p.x - x) < 0.12 && Math.abs(p.y - y) < 0.1)) return { x, y };
    }
  }
  return { x: 0.5, y: 0.5 };
}
