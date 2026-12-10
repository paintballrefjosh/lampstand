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
      await Promise.all([
        page.waitForURL(/\/signin/, { timeout: 15_000 }),
        page.getByRole("button", { name: /save new password/i }).click(),
      ]);
      await attempt(TEST_NEW_PASSWORD);
    }
  }
}

async function setScheme(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate((s) => localStorage.setItem("theme", s), scheme);
}

test.describe("Home look: Matrix", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`renders in ${scheme}`, async ({ page }) => {
      await signInAsTestUser(page);
      await setScheme(page, scheme);
      await page.goto("/?theme=matrix");
      const root = page.locator('[data-look="matrix"]');
      await expect(root).toBeVisible();
      await expect(root.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(root.getByRole("search")).toBeVisible();
      await expect(root.getByRole("heading", { name: /needs you/i })).toBeVisible();
    });
  }

  test("no horizontal page scroll at 390 px", async ({ page }) => {
    await signInAsTestUser(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?theme=matrix");
    await expect(page.locator('[data-look="matrix"]')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("the falling characters are drawn only when motion is allowed", async ({ page }) => {
    await signInAsTestUser(page);
    // A canvas that has been painted has at least one non-transparent pixel.
    const painted = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('[data-look="matrix"] canvas');
        const ctx = c?.getContext("2d");
        if (!c || !ctx) return false;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) return true;
        return false;
      });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?theme=matrix");
    await expect.poll(painted, { timeout: 5000 }).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(painted, { timeout: 5000 }).toBe(false);
  });
});
