import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Attendance, ceiling fisheye cameras (docs/attendance.md). Two cameras are added to a throwaway room; their pictures are SIMULATED
// (tests/e2e/fixtures, made by services/vision/tests/make_sample.py) and uploaded, so nothing reaches a camera or a stream. The test
// lines the cameras up on the room picture page, checks the preview and builds the room picture.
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
const ROOM = `[e2e] Fisheye room ${STAMP}`;

test("attendance: a room picture from two ceiling fisheye cameras", async ({ page }) => {
  await signInAsTestUser(page);
  const api = page.request;
  let roomId = "";
  const cameraIds: string[] = [];
  try {
    const room = await api.post("/api/locations", { data: { name: ROOM } });
    expect(room.status()).toBeLessThan(300);
    roomId = ((await room.json()) as { id: string }).id;
    const planPut = await api.put(`/api/attendance/plans/${roomId}`, { data: { widthFt: 80, depthFt: 60, imageOpacity: 0.6, objects: [], boxes: [] } });
    expect(planPut.status()).toBe(200);

    const jpeg = (name: string) => ({ name: `${name}.jpg`, mimeType: "image/jpeg", buffer: readFileSync(join(FIXTURES, `${name}.jpg`)) });
    for (const [name, file] of [["North camera", "ceiling-fisheye-a"], ["South camera", "ceiling-fisheye-b"]] as const) {
      const cam = await api.post("/api/attendance/cameras", { data: { name, locationId: roomId, sourceUrl: "rtsp://cam.example.invalid/x", enabled: false } });
      expect(cam.status()).toBeLessThan(300);
      const id = ((await cam.json()) as { id: string }).id;
      cameraIds.push(id);
      const up = await api.post(`/api/attendance/cameras/${id}/picture`, { multipart: { file: jpeg(file) } });
      expect(up.status()).toBe(201);
      expect(((await up.json()) as { hasPicture: boolean }).hasPicture).toBe(true);
    }
    // Only a JPEG is taken as a camera picture.
    const png = await api.post(`/api/attendance/cameras/${cameraIds[0]}/picture`, { multipart: { file: { name: "x.png", mimeType: "image/png", buffer: Buffer.from("not a picture") } } });
    expect(png.status()).toBe(400);

    await page.goto(`/attendance/plans/${roomId}/background`);
    await expect(page.getByRole("heading", { name: "Room picture from cameras" })).toBeVisible();
    // Nothing is ticked yet: nothing is drawn.
    await expect(page.getByText(/Tick a camera that has a picture/)).toBeVisible();

    const line = async (camera: string, x: number) => {
      await page.getByRole("checkbox", { name: camera }).check();
      await page.getByLabel("Across (ft)", { exact: true }).fill(String(x));
      await page.getByLabel("Down (ft)", { exact: true }).fill("30");
      await page.getByLabel("Height above the floor (ft)").fill("14");
    };
    await line("North camera", 25);
    await line("South camera", 55);
    await expect(page.getByText(/The cameras together see \d+ % of the room/)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("svg image").first()).toBeVisible();
    // Lining up suggests settings for the admin to review, and can be undone (nothing is saved by it).
    await page.getByRole("button", { name: "Line the cameras up" }).click();
    await expect(page.getByRole("heading", { name: "What lining up did" })).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Undo the line-up" }).click();
    await expect(page.getByText("Back to the settings from before.")).toBeVisible();
    await expect(page.getByLabel("Across (ft)", { exact: true })).toHaveValue("55");
    // Light and dark, desktop and phone-sized (the sweep in zz-accessibility cannot reach a page that needs a room and cameras).
    for (const scheme of ["light", "dark"] as const) {
      for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 800 }]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize(size);
        await axe(page);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.getByRole("button", { name: "Use this as the room picture" }).click();
    await expect(page.getByText(/The room picture is saved/)).toBeVisible({ timeout: 30_000 });

    const plan = (await (await api.get(`/api/attendance/plans/${roomId}`)).json()) as { hasImage: boolean; imageWidth: number; imageHeight: number; widthFt: number; depthFt: number };
    expect(plan.hasImage).toBe(true);
    // The picture has the room's proportions, so the plan stretches nothing.
    expect(Math.abs(plan.imageWidth / plan.imageHeight - plan.widthFt / plan.depthFt)).toBeLessThan(0.02);
    const img = await api.get(`/api/attendance/plans/${roomId}/image`);
    expect(img.headers()["content-type"]).toBe("image/jpeg");
    // The lens setups were saved with the cameras.
    const cams = (await (await api.get(`/api/attendance/cameras?location=${roomId}`)).json()) as Array<{ name: string; fisheye: { x: number; heightFt: number } | null }>;
    expect(cams.find((c) => c.name === "North camera")?.fisheye).toMatchObject({ x: 25, heightFt: 14 });

    // A wrong request is refused, not drawn.
    const bad = await api.post(`/api/attendance/plans/${roomId}/background/preview`, { data: { cameras: [{ cameraId: cameraIds[0], fisheye: { x: 1, y: 1, heightFt: 0.2 } }] } });
    expect(bad.status()).toBe(400);
  } finally {
    for (const id of cameraIds) await api.delete(`/api/attendance/cameras/${id}`).catch(() => undefined);
    if (roomId) await api.delete(`/api/locations/${roomId}`).catch(() => undefined);
  }
});
