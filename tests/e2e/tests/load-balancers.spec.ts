import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Load balancers in the browser (docs/load-balancers.md). Walks the module's pages, runs axe over them in the light and dark
// schemes at a desktop and a 390 px width, and checks the two certificate rules the page must show: the HTTP-01 warning and
// the refusal of a wildcard name under HTTP-01. The cluster used for the certificate checks is made through the API and
// removed again at the end; no node is contacted (a cluster with no nodes).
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

const CLUSTER_NAME = `[e2e] Load balancer ${Date.now()}`;

/** The module's screens that need no data: the list, the guide, the settings. */
const ROUTES = ["/load-balancers", "/load-balancers/guide", "/load-balancers/settings"];

async function axeViolations(page: Page): Promise<string[]> {
  await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

/** Sets the colour scheme before the page loads, so the first paint is the one under test. */
async function setScheme(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
}

test("load balancers: the module's pages load", async ({ page }) => {
  await signInAsTestUser(page);
  for (const route of ROUTES) {
    const res = await page.goto(route, { waitUntil: "domcontentloaded" });
    expect(res?.status(), route).toBeLessThan(400);
    await expect(page.locator("main")).toBeVisible();
  }
});

for (const scheme of ["light", "dark"] as const) {
  for (const width of [{ name: "desktop", w: 1280, h: 900 }, { name: "phone 390px", w: 390, h: 844 }]) {
    test(`load balancers: axe sweep, ${scheme}, ${width.name}`, async ({ page }) => {
      await page.setViewportSize({ width: width.w, height: width.h });
      await setScheme(page, scheme);
      await signInAsTestUser(page);
      const failures: string[] = [];
      for (const route of ROUTES) {
        await page.goto(route, { waitUntil: "networkidle" }).catch(() => undefined);
        const v = await axeViolations(page);
        for (const line of v) failures.push(`${route}: ${line}`);
        // No horizontal scrolling of the page itself at this width (tables scroll inside their own region).
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${route} page scrolls sideways`).toBeLessThanOrEqual(1);
      }
      expect(failures).toEqual([]);
    });
  }
}

test.describe("load balancers: certificate rules", () => {
  let clusterId: string | null = null;

  test.afterAll(async ({ browser }) => {
    if (!clusterId) return;
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await signInAsTestUser(page);
    await page.request.delete(`/api/load-balancers/clusters/${clusterId}`).catch(() => undefined);
    await ctx.close();
  });

  test("HTTP-01 shows its warning, and a wildcard name cannot be requested with it", async ({ page }) => {
    await signInAsTestUser(page);
    await page.goto("/load-balancers", { waitUntil: "networkidle" });
    const add = page.getByRole("button", { name: "Add a cluster" });
    test.skip((await add.count()) === 0, "the test user cannot add clusters (the load balancer admin tier is needed)");

    // A cluster with no nodes and no addresses: nothing is contacted.
    const made = await page.request.post("/api/load-balancers/clusters", { data: { name: CLUSTER_NAME, virtualIp: "", publicAddress: "", notes: "" } });
    expect(made.ok()).toBeTruthy();
    clusterId = ((await made.json()) as { id: string }).id;

    await page.goto(`/load-balancers/${clusterId}/certificates`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Request a certificate" }).click();
    const dialog = page.getByRole("dialog", { name: "Request a certificate" });
    await expect(dialog).toBeVisible();

    // HTTP validation is the default: its warning is shown, and a wildcard is refused in the same dialog.
    await expect(dialog.getByRole("note")).toContainText("HTTP validation cannot issue wildcard certificates");
    await dialog.getByLabel("Names").fill("*.example.org");
    await expect(dialog.getByRole("alert")).toContainText("A wildcard name needs DNS validation");
    await expect(dialog.getByRole("button", { name: "Request certificate" })).toBeDisabled();

    // Switching to DNS validation lifts the refusal.
    await dialog.getByLabel("DNS validation (Cloudflare)").check();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Request certificate" })).toBeEnabled();
  });
});
