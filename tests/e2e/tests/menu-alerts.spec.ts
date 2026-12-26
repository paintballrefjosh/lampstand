import { test, expect, type Page } from "@playwright/test";

// The alert list in the top-bar menu: it belongs to the alert circle, not to the menu. The alerts are made up here (the
// route is stubbed), so nothing on the site changes.
const TEST_USER = "regression-test@local";
const TEST_DEFAULT_PASSWORD = "regression-default-pwd";
const TEST_NEW_PASSWORD = "regression-changed-pwd-1";

async function signInAsTestUser(page: Page) {
  async function attempt(password: string) {
    await page.goto("/signin");
    await page.getByLabel("Email or username").fill(TEST_USER);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/signin") || u.search.includes("error="), {
      timeout: 15_000,
    });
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


test("menu alerts open on the circle or the keyboard, never by clicking the menu", async ({ page }) => {
  await signInAsTestUser(page);
  const alert = (id: string) => ({ id, severity: "warning", text: `Made-up alert ${id}`, dismissible: false, dismissed: false });
  await page.route("**/api/nav-alerts", (r) =>
    r.fulfill({ json: { "/monitoring": { notice: 0, warning: 2, critical: 0, items: [alert("one"), alert("two")] } } }),
  );
  await page.goto("/");
  const menu = page.getByRole("button", { name: /^IT/ });
  const list = page.getByRole("group", { name: /^Alerts on/ });
  // The menu asks again when a page says its problems changed; the first answer came with the page.
  await expect(async () => {
    await page.evaluate((name) => window.dispatchEvent(new Event(name)), "monitoring:health-refresh");
    await expect(menu.locator("[data-alert=warning]")).toHaveText(/^2/, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });

  const label = (await menu.getByText("IT", { exact: true }).boundingBox())!;
  await page.mouse.move(label.x + 3, label.y + 5);
  await page.mouse.down();
  await expect(list).toHaveCount(0);
  await page.mouse.up();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(list).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(list).toHaveCount(0);

  await menu.locator("[data-alert=warning]").hover();
  await expect(list).toHaveCount(1);
  await page.mouse.move(5, 600);
  await expect(list).toHaveCount(0);
});
