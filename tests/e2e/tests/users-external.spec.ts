import { test, expect, type Page } from "@playwright/test";

// The provider settings and the create call are fake answers (page.route): no account is made and no setting is read.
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

test.describe("New user: external sign-in", () => {
  test("makes an account with no password or invite, and only for an address a provider can take", async ({ page }) => {
    await signInAsTestUser(page);
    await page.route("**/api/users/external-providers", (route) =>
      route.fulfill({
        json: {
          google: { enabled: true, workspaceDomain: "church.example", allowExternalWithApproval: false },
          microsoft: { enabled: false, tenant: "common", allowedDomains: [] },
        },
      }),
    );
    let sent: Record<string, unknown> | null = null;
    await page.route("**/api/users", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sent = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 201, json: { id: "77777777-7777-4777-8777-777777777777" } });
    });

    await page.goto("/admin/users");
    await page.getByRole("button", { name: /new user/i }).click();
    await page.getByRole("button", { name: "External sign-in" }).click();
    await expect(page.getByLabel(/^Password/)).toHaveCount(0);
    const create = page.getByRole("button", { name: /create/i });

    await page.getByLabel("Display name").fill("Pat External");
    await page.getByLabel("Email", { exact: true }).fill("pat@elsewhere.example");
    await expect(page.getByText("Google sign-in is limited to @church.example addresses.")).toBeVisible();
    await expect(create).toBeDisabled();

    await page.getByLabel("Email", { exact: true }).fill("pat@church.example");
    await expect(page.getByText(/signs in with Google using this email address/)).toBeVisible();
    await create.click();
    await expect.poll(() => sent).toMatchObject({ email: "pat@church.example", externalSignIn: true, sendInvite: false });
    expect(sent).not.toHaveProperty("password");
  });
});
