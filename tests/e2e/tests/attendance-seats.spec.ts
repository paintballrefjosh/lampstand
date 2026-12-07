import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Attendance seat view, room outline and empty-room picture (docs/attendance.md). A throwaway L-shaped room with a row of chairs and one
// switched-off camera holding a SIMULATED picture (tests/e2e/fixtures): nothing reaches a camera or a stream.
const TEST_USER = "regression-test@local";
const TEST_DEFAULT_PASSWORD = "regression-default-pwd";
const TEST_NEW_PASSWORD = "regression-changed-pwd-1";

test.describe.configure({ mode: "serial" });

async function signInAsTestUser(page: Page) {
  async function attempt(password: string) {
    await page.goto("/signin");
    await page.getByLabel("Email or username").fill(TEST_USER);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/signin") || u.search.includes("error="), { timeout: 15_000 });
  }
  await attempt(TEST_NEW_PASSWORD);
  if (page.url().includes("/signin")) {
    await attempt(TEST_DEFAULT_PASSWORD);
    if (page.url().includes("/change-password")) {
      await page.getByLabel("New password").fill(TEST_NEW_PASSWORD);
      await page.getByLabel("Confirm password").fill(TEST_NEW_PASSWORD);
      await Promise.all([page.waitForURL(/\/signin/, { timeout: 15_000 }), page.getByRole("button", { name: /save new password/i }).click()]);
      await attempt(TEST_NEW_PASSWORD);
    }
  }
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}


const FIXTURES = join(__dirname, "..", "fixtures");
const STAMP = Date.now();

test("attendance: the seat view, the room outline and the empty-room picture", async ({ page }) => {
  await signInAsTestUser(page);
  const api = page.request;
  let roomId = "";
  let cameraId = "";
  try {
    const room = await api.post("/api/locations", { data: { name: `[e2e] Seats room ${STAMP}` } });
    expect(room.status()).toBeLessThan(300);
    roomId = ((await room.json()) as { id: string }).id;
    const L = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 60 }, { x: 0, y: 60 }];
    const row = { id: "row1", type: "chair-row", name: "", x: 15, y: 40, widthFt: 14.4, depthFt: 1.6, rotationDeg: 0, locked: false, order: 1, count: 8, spacingFt: 1.8 };
    const put = await api.put(`/api/attendance/plans/${roomId}`, { data: { widthFt: 60, depthFt: 60, imageOpacity: 0.6, objects: [row], boxes: [], outline: L } });
    expect(put.status()).toBe(200);

    // A camera that is switched off and never read: its picture is a simulated one, so the seat view has nothing live to show.
    const cam = await api.post("/api/attendance/cameras", { data: { name: "Ceiling", locationId: roomId, sourceUrl: "rtsp://cam.example.invalid/x", enabled: false, fisheye: { x: 15, y: 40, heightFt: 14 } } });
    expect(cam.status()).toBeLessThan(300);
    cameraId = ((await cam.json()) as { id: string }).id;
    const up = await api.post(`/api/attendance/cameras/${cameraId}/picture`, { multipart: { file: { name: "a.jpg", mimeType: "image/jpeg", buffer: readFileSync(join(FIXTURES, "ceiling-fisheye-a.jpg")) } } });
    expect(up.status()).toBe(201);
    const ref = await api.post(`/api/attendance/cameras/${cameraId}/reference`);
    expect(ref.status()).toBeLessThan(300);
    expect(((await ref.json()) as { hasReference: boolean }).hasReference).toBe(true);

    // The cameras page says so.
    await page.goto("/attendance/cameras");
    await expect(page.getByText(/Empty-room picture kept/)).toBeVisible();

    // The seat view: every seat is unknown, and says why.
    await page.goto("/attendance/seats");
    await expect(page.getByRole("link", { name: /Seats room/ })).toBeVisible();
    await page.goto(`/attendance/seats/${roomId}`);
    await expect(page.getByRole("heading", { name: /Seats room/ })).toBeVisible();
    await expect(page.getByRole("img", { name: /Seat map of .*: 0 free, 0 taken, 8 cannot be told/ })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/No camera has read this room lately/)).toBeVisible();
    for (const scheme of ["light", "dark"] as const) {
      for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 800 }]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize(size);
        await axe(page);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    // The plan editor: the room is an L, its corners can be moved, and it can be made a rectangle again.
    await page.goto(`/attendance/plans/${roomId}`);
    await expect(page.getByRole("heading", { name: "Room shape" })).toBeVisible();
    await expect(page.getByText(/The room has 6 walls/)).toBeVisible();
    await page.getByRole("button", { name: "Move the corners" }).click();
    await expect(page.getByRole("button", { name: "Add a corner" })).toBeVisible();
    for (const scheme of ["light", "dark"] as const) {
      for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 800 }]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize(size);
        await axe(page);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Make it a rectangle again" }).click();
    await expect(page.getByRole("button", { name: /Draw the room's walls/ })).toBeVisible();
    await page.getByRole("button", { name: "Save plan" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    const after = (await (await api.get(`/api/attendance/plans/${roomId}`)).json()) as { outline: unknown };
    expect(after.outline).toBeNull();
  } finally {
    if (cameraId) await api.delete(`/api/attendance/cameras/${cameraId}`).catch(() => undefined);
    if (roomId) await api.delete(`/api/locations/${roomId}`).catch(() => undefined);
  }
});
