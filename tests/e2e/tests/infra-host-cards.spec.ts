import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// The host page's cards can be moved, resized and hidden by each person (docs: .claude/rules/monitoring.md, "Host page cards").
// Makes one SWITCHED-OFF infra host on 127.0.0.1 through the API (the poller never reads it), arranges its cards with the
// keyboard, hides one, checks that the arrangement is kept after a reload and for another host, resets it, runs axe in the
// arranging view, and removes what it made. The person's own arrangement is cleared at the start and the end.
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

const STAMP = Date.now();
const HOST = `[e2e] host cards ${STAMP}`;

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

// Runs even when the test failed or timed out, and clears hosts an earlier run could not.
test.afterEach(async ({ page }) => {
  const res = await page.request.get("/api/infra/targets");
  if (!res.ok()) return;
  for (const t of (await res.json()) as Array<{ id: string; name: string }>) {
    if (t.name.startsWith("[e2e] host cards")) await page.request.delete(`/api/infra/targets/${t.id}`);
  }
});

test("host page: arrange the cards with the keyboard, hide one, keep it across reloads and hosts, reset", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAsTestUser(page);
  const api = page.request;
  await api.delete("/api/dashboard/host-layout");
  const made = await api.post("/api/infra/targets", { data: { name: HOST, os: "linux", host: "127.0.0.1", enabled: false } });
  expect(made.status()).toBeLessThan(300);
  const host = await made.json();
  const other = await (await api.post("/api/infra/targets", { data: { name: `${HOST} b`, os: "linux", host: "127.0.0.1", enabled: false } })).json();
  page.on("dialog", (d) => void d.accept());
  try {
    await page.goto(`/monitoring/infra/${host.id}`);
    const alerts = page.locator('[data-card-id="alerts"]');
    await expect(alerts).toBeVisible();
    await expect(page.locator('[data-card-id="alerts"] .host-card-handle')).toHaveCount(0);

    await page.getByRole("button", { name: "Arrange cards" }).click();
    await axe(page);

    // Keyboard: Shift+Right widens, an arrow moves it earlier; each is announced.
    const grip = page.getByRole("button", { name: "Move or resize Service monitors" });
    await grip.focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(page.getByTestId("host-card-announce")).toContainText("Service monitors is now 11 of 12 columns wide");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("host-card-announce")).toContainText(/Service monitors moved to position \d+ of \d+/);

    // A list card can be set to scroll inside; Alert history starts that way.
    await expect(page.getByRole("button", { name: "Scroll inside Alert history" })).toHaveAttribute("aria-pressed", "true");
    const scrollToggle = page.getByRole("button", { name: "Scroll inside Service monitors" });
    await expect(scrollToggle).toHaveAttribute("aria-pressed", "false");
    await scrollToggle.click();
    await expect(scrollToggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("host-card-announce")).toContainText("Service monitors now scrolls inside");

    // Hide a card; it is listed to bring back.
    const put = page.waitForResponse((r) => r.url().includes("/api/dashboard/host-layout") && r.request().method() === "PUT" && (r.request().postData() ?? "").includes('"hidden":["alerts"]'));
    await page.getByRole("button", { name: "Hide Alert history" }).click();
    await expect(alerts).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show Alert history" })).toBeVisible();
    const saved1 = await put;
    expect(saved1.status(), await saved1.text()).toBe(200);

    // Kept after a reload, for this host and another one.
    for (const id of [host.id, other.id]) {
      await page.goto(`/monitoring/infra/${id}`);
      await expect(page.locator('[data-card-id="alerts"]')).toHaveCount(0);
      await expect(page.locator('[data-card-id="services.monitors"]')).toBeVisible();
    }
    const saved = await (await api.get("/api/dashboard/host-layout")).json();
    expect(saved.hidden).toEqual(["alerts"]);
    expect(saved.cards.find((c: { id: string; w: number }) => c.id === "services.monitors")).toMatchObject({ w: 11, scroll: true });

    // Bring it back, then reset everything.
    await page.getByRole("button", { name: "Arrange cards" }).click();
    await page.getByRole("button", { name: "Show Alert history" }).click();
    await expect(page.locator('[data-card-id="alerts"]')).toBeVisible();
    await page.getByRole("button", { name: "Reset layout" }).click();
    await expect.poll(async () => (await (await api.get("/api/dashboard/host-layout")).json()).cards.length).toBe(0);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "Arrange cards" })).toBeVisible();

    // The API refuses what is not an arrangement.
    const bad = await api.put("/api/dashboard/host-layout", { data: { cards: [{ id: "x", x: 99, y: 0, w: 3, h: null }], hidden: [] } });
    expect(bad.status()).toBe(400);
  } finally {
    await api.delete("/api/dashboard/host-layout", { timeout: 10_000 });
  }
});
