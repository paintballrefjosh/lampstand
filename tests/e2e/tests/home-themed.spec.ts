import { test, expect, type Page } from "@playwright/test";

const TEST_USER = "regression-test@local";
const TEST_DEFAULT_PASSWORD = "regression-default-pwd";
const TEST_NEW_PASSWORD = "regression-changed-pwd-1";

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

// The departure board, Sunday bulletin, blueprint and church year looks: each renders in both schemes and fits a phone.
// Nothing here performs a real action.
for (const look of ["departures", "bulletin", "blueprint", "church-year"]) {
  test.describe(`Home look: ${look}`, () => {
    for (const scheme of ["light", "dark"] as const) {
      test(`renders in ${scheme}`, async ({ page }) => {
        await signInAsTestUser(page);
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate((s) => localStorage.setItem("theme", s), scheme);
        await page.goto(`/?theme=${look}`);
        const root = page.locator(`[data-look="${look}"]`);
        await expect(root).toBeVisible();
        await expect(root.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(root.getByRole("search")).toBeVisible();
      });
    }

    test("no horizontal page scroll at 390 px", async ({ page }) => {
      await signInAsTestUser(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/?theme=${look}`);
      await expect(page.locator(`[data-look="${look}"]`)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}

test("a room is put on the building plan, moved with the keyboard, saved and drawn", async ({ page }) => {
  await signInAsTestUser(page);
  const made = await page.request.post("/api/v1/locations", { data: { name: `E2E plan room ${Date.now()}`, building: "E2E building" } });
  test.skip(made.status() === 403, "the test user may not edit rooms");
  const room = (await made.json()) as { id: string; name: string };
  try {
    await page.goto("/rooms/map");
    await page.getByLabel("Building").selectOption("E2E building").catch(() => {}); // only one building: no choice shown
    await page.getByRole("button", { name: `Add ${room.name}` }).click();
    const shape = page.getByRole("button", { name: new RegExp(`^${room.name}:`) });
    await shape.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    await page.getByRole("button", { name: "Save the plan" }).click();
    await expect(page.getByText("Saved the plan.")).toBeVisible();
    const saved = (await (await page.request.get(`/api/v1/locations/${room.id}`)).json()) as { map: unknown };
    expect(saved.map).toEqual({ x: 11, y: 10, width: 30, depth: 21 });
    await page.goto("/?theme=blueprint");
    await expect(page.locator('[data-look="blueprint"]').getByRole("link", { name: /^E2E/ })).toBeVisible();
  } finally {
    await page.request.delete(`/api/v1/locations/${room.id}`);
  }
});
