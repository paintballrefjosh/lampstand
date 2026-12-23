import { test, expect, type Page } from "@playwright/test";

// Live updates: the server must accept a page's room subscription. A refused one leaves the socket connected, so the page
// neither hears events nor falls back to polling. The second test makes one ticket and closes it.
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

test("a comment on a ticket shows on a page that is already open, over the socket", async ({ page }) => {
  await signInAsTestUser(page);
  const made = await page.request.post("/api/v1/tickets", { data: { title: `[e2e] Live update ${Date.now()}`, description: "made by realtime.spec.ts" } });
  expect(made.status()).toBeLessThan(300);
  const ticket = (await made.json()) as { id: string };
  try {
    const sent: string[] = [];
    const received: string[] = [];
    page.on("websocket", (ws) => {
      ws.on("framesent", (f) => sent.push(String(f.payload)));
      ws.on("framereceived", (f) => received.push(String(f.payload)));
    });
    await page.goto(`/tickets/${ticket.id}`);
    await expect.poll(() => sent.some((s) => s.startsWith('42["subscribe"') && s.includes(ticket.id))).toBe(true);
    await page.waitForTimeout(1_000);
    expect(received.filter((f) => f.startsWith('42["exception"'))).toEqual([]);

    const body = `Heard live ${Date.now()}`;
    const res = await page.request.post(`/api/v1/tickets/${ticket.id}/comments`, { data: { body } });
    expect(res.status()).toBeLessThan(300);
    await expect(page.getByText(body)).toBeVisible();
    // It came as an event, and the event says only which ticket (no comment text in a room people share).
    const events = received.filter((f) => f.startsWith('42["ticket:changed"'));
    expect(events.length).toBeGreaterThan(0);
    expect(events.join()).not.toContain(body);
  } finally {
    await page.request.patch(`/api/v1/tickets/${ticket.id}`, { data: { status: "closed" } });
  }
});
