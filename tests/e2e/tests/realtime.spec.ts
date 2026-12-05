import { test, expect, type Page } from "@playwright/test";

// Live updates: the server must accept a page's room subscription. A refused one leaves the socket connected, so the page
// neither hears events nor falls back to polling. Nothing is created or changed.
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

test("the infrastructure page's live-update subscription is accepted", async ({ page }) => {
  await signInAsTestUser(page);
  const sent: string[] = [];
  const refused: string[] = [];
  page.on("websocket", (ws) => {
    ws.on("framesent", (f) => sent.push(String(f.payload)));
    ws.on("framereceived", (f) => {
      if (String(f.payload).startsWith('42["exception"')) refused.push(String(f.payload));
    });
  });
  await page.goto("/monitoring/infra");
  await expect.poll(() => sent.some((s) => s.startsWith('42["subscribe",["infra"]'))).toBe(true);
  // Give the server time to answer.
  await page.waitForTimeout(2_000);
  expect(refused).toEqual([]);
});
