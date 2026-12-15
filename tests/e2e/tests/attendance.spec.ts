import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Attendance in the browser (docs/attendance.md). Makes one throwaway room with a plan of three count boxes, one event that is on
// now, types numbers into the boxes on the counting page, checks the dashboard and the plan editor, then removes everything.
// No camera is added: nothing here reads a stream.
const TEST_USER = "regression-test@local";
const TEST_DEFAULT_PASSWORD = "regression-default-pwd";
const TEST_NEW_PASSWORD = "regression-changed-pwd-1";
// A 1x1 PNG: enough for the picture upload to read its size and type.
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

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

const STAMP = Date.now();
const ROOM = `[e2e] Sanctuary ${STAMP}`;
const TITLE = `[e2e] Sunday service ${STAMP}`;

test("attendance: plan, event, counting, dashboard and the plan editor", async ({ page }) => {
  await signInAsTestUser(page);
  const api = page.request;
  let roomId = "";
  let eventId = "";
  let seriesId = "";
  try {
    const room = await api.post("/api/locations", { data: { name: ROOM } });
    expect(room.status()).toBeLessThan(300);
    roomId = ((await room.json()) as { id: string }).id;

    // A plan: three count boxes (the sections a counter counts) and a few drawn things.
    const box = (id: string, label: string, x: number) => ({ id, label, x, y: 6, widthFt: 5, depthFt: 6, capacity: label === "Left" ? 100 : null });
    const planPut = await api.put(`/api/attendance/plans/${roomId}`, {
      data: {
        widthFt: 20,
        depthFt: 14,
        imageOpacity: 0.6,
        objects: [
          { id: "stage1", type: "stage", name: "", x: 10, y: 1.5, widthFt: 12, depthFt: 3, rotationDeg: 0, locked: false, order: 0 },
          { id: "row1", type: "chair-row", name: "", x: 5, y: 8, widthFt: 4.4, depthFt: 0.5, rotationDeg: 0, locked: false, order: 1, count: 8, spacingFt: 0.55 },
          { id: "booth1", type: "booth", name: "", x: 10, y: 12.5, widthFt: 3, depthFt: 1.5, rotationDeg: 0, locked: false, order: 2 },
        ],
        boxes: [box("b-left", "Left", 4), box("b-mid", "Middle", 10), box("b-right", "Right", 16)],
      },
    });
    expect(planPut.status()).toBe(200);

    // The picture under the plan: sniffed from its bytes, served back as an image.
    const up = await api.post(`/api/attendance/plans/${roomId}/image`, { multipart: { file: { name: "plan.png", mimeType: "image/png", buffer: PNG_1X1 } } });
    expect(up.status()).toBe(201);
    expect(((await up.json()) as { hasImage: boolean }).hasImage).toBe(true);
    const img = await api.get(`/api/attendance/plans/${roomId}/image`);
    expect(img.status()).toBe(200);
    expect(img.headers()["content-type"]).toBe("image/png");
    const notImage = await api.post(`/api/attendance/plans/${roomId}/image`, { multipart: { file: { name: "x.png", mimeType: "image/png", buffer: Buffer.from("not a picture at all") } } });
    expect(notImage.status()).toBe(400);

    // An event that is on now.
    const ev = await api.post("/api/attendance/events", { data: { title: TITLE, locationId: roomId, startsAt: new Date(Date.now() - 10 * 60_000).toISOString(), durationMin: 90 } });
    expect(ev.status()).toBeLessThan(300);
    eventId = ((await ev.json()) as { id: string }).id;

    // A weekly series makes its events ahead of time, and saving it twice makes no duplicates.
    const sr = await api.post("/api/attendance/series", { data: { title: `[e2e] weekly ${STAMP}`, locationId: roomId, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "23:00", durationMin: 60, startsOn: new Date().toISOString().slice(0, 10) } });
    expect(sr.status()).toBeLessThan(300);
    seriesId = ((await sr.json()) as { id: string }).id;
    const week = async () => ((await (await api.get(`/api/attendance/events?series=${seriesId}&to=${encodeURIComponent(new Date(Date.now() + 40 * 86_400_000).toISOString())}`)).json()) as unknown[]).length;
    const made = await week();
    expect(made).toBeGreaterThanOrEqual(27);
    await api.patch(`/api/attendance/series/${seriesId}`, { data: { durationMin: 60 } });
    expect(await week()).toBe(made);

    // The counting page: type a number into each box and save.
    await page.goto(`/attendance/events/${eventId}`);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(page.getByRole("img", { name: /Floor plan of/ })).toBeVisible();
    await page.getByLabel("Left", { exact: true }).fill("62");
    await page.getByLabel("Middle", { exact: true }).fill("48");
    await page.getByLabel("Right", { exact: true }).fill("31");
    await axe(page);
    await page.getByRole("button", { name: /Save 3 numbers/ }).click();
    await expect(page.getByText(/Saved 3 numbers/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Attendance figure" }).locator("xpath=..").getByText("141", { exact: true })).toBeVisible();
    // The same numbers after a reload, and one box fixed by entering it again.
    await page.reload();
    await expect(page.getByLabel("Left", { exact: true })).toHaveValue("62");
    await page.getByLabel("Left", { exact: true }).fill("70");
    await page.getByRole("button", { name: /Save 1 number/ }).click();
    await expect(page.getByText(/Saved 1 number/)).toBeVisible();
    const detail = (await (await api.get(`/api/attendance/events/${eventId}`)).json()) as { counts: { manual: number; figure: number }; entries: unknown[]; boxesCounted: number };
    expect(detail.counts.manual).toBe(149);
    expect(detail.counts.figure).toBe(149);
    expect(detail.entries).toHaveLength(4);
    expect(detail.boxesCounted).toBe(3);
    // A box that is not on the plan, and a closed event, are refused.
    expect((await api.post(`/api/attendance/events/${eventId}/counts`, { data: { entries: [{ boxId: "nope", count: 1 }] } })).status()).toBe(400);
    expect((await api.patch(`/api/attendance/events/${eventId}`, { data: { closed: true } })).status()).toBe(200);
    expect((await api.post(`/api/attendance/events/${eventId}/counts`, { data: { entries: [{ boxId: "b-left", count: 5 }] } })).status()).toBe(409);
    await api.patch(`/api/attendance/events/${eventId}`, { data: { closed: false } });

    // The events list and the dashboard.
    await page.goto("/attendance/events");
    await expect(page.getByRole("link", { name: TITLE })).toBeVisible();
    await axe(page);
    await page.goto("/attendance");
    await expect(page.getByRole("group", { name: /Attendance of \d+ events/ })).toBeVisible();
    await page.getByText("Show the numbers as a table").click();
    await expect(page.getByRole("cell", { name: TITLE })).toBeVisible();
    await axe(page);

    // The plan editor: draw a rectangle by dragging, then save, and it is in the plan.
    await page.goto(`/attendance/plans/${roomId}`);
    await expect(page.getByRole("heading", { name: new RegExp(ROOM.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })).toBeVisible();
    await expect(page.getByText("On this plan (3 boxes, 3 objects)")).toBeVisible();
    await page.getByRole("button", { name: "Rectangle" }).click();
    const canvas = page.getByRole("application", { name: /Floor plan canvas/ }).locator("svg").first();
    const b = (await canvas.boundingBox())!;
    await page.mouse.move(b.x + b.width * 0.05, b.y + b.height * 0.06);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.15, b.y + b.height * 0.14, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByText("On this plan (3 boxes, 4 objects)")).toBeVisible();
    await page.getByLabel("Name", { exact: true }).fill("Side table");
    await axe(page);
    await page.getByRole("button", { name: "Save plan" }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
    const saved = (await (await api.get(`/api/attendance/plans/${roomId}`)).json()) as { objects: Array<{ type: string; name: string }> };
    expect(saved.objects.some((o) => o.type === "rectangle" && o.name === "Side table")).toBe(true);
  } finally {
    if (seriesId) await api.delete(`/api/attendance/series/${seriesId}`);
    if (eventId) await api.delete(`/api/attendance/events/${eventId}`);
    if (roomId) await api.delete(`/api/locations/${roomId}`);
  }
});
