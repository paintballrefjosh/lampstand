import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// The signage floor plan: placing, dragging, the arrow keys, Delete, and axe in light and dark, desktop and 390 px. Makes a
// building, a floor and three screens with no Pi through the API and removes them.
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


interface Placement { screenId: string; x: number; y: number }

test("signage floor plan: place, drag, arrow keys, Delete, and no accessibility violations", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signInAsTestUser(page);
  const api = page.request;
  const me = await (await api.get("/api/me")).json().catch(() => null);
  test.skip(!!me && Array.isArray(me.permissions) && !me.permissions.includes("signage:admin"), "the regression account is not a Signage admin here");

  const stamp = Date.now();
  const names = [`[e2e] Plan A ${stamp}`, `[e2e] Plan B ${stamp}`, `[e2e] Plan C ${stamp}`];
  const post = async (path: string, data: unknown) => {
    const r = await api.post(path, { data });
    expect(r.status(), path).toBeLessThan(300);
    return (await r.json()) as { id: string };
  };
  const building = await post("/api/signage/floorplan/buildings", { name: `[e2e] Hall ${stamp}` });
  const floor = await post("/api/signage/floorplan/floors", { buildingId: building.id, name: "Main floor" });
  const a = await post("/api/signage/screens", { name: names[0] });
  const b = await post("/api/signage/screens", { name: names[1] });
  const c = await post("/api/signage/screens", { name: names[2] });
  const saved = async (): Promise<Placement[]> => {
    const plan = (await (await api.get("/api/signage/floorplan")).json()) as { buildings: Array<{ floors: Array<{ id: string; placements: Placement[] }> }> };
    return plan.buildings.flatMap((x) => x.floors).find((f) => f.id === floor.id)!.placements;
  };
  const at = async (id: string) => (await saved()).find((p) => p.screenId === id);
  const open = async (p: Page) => {
    await p.goto("/signage/floorplan");
    await p.getByRole("button", { name: "Edit", exact: true }).click();
    await p.getByRole("button", { name: /^Building: / }).click();
    await p.getByRole("button", { name: new RegExp(`^\\[e2e\\] Hall ${stamp}`) }).click();
    await expect(p.getByRole("button", { name: /^Floor: Main floor/ })).toBeVisible();
  };
  const chip = (p: Page, n: number) => p.getByRole("button", { name: new RegExp(`^\\[e2e\\] Plan ${n ? "B" : "A"} ${stamp}, `) });

  try {
    // Tall enough for the whole sheet, so a drag stays inside the window.
    await page.setViewportSize({ width: 1280, height: 1100 });
    await open(page);
    await page.getByRole("button", { name: `Place ${names[1]} on Main floor` }).click();
    await expect(chip(page, 1)).toBeVisible();
    await expect.poll(async () => await at(b.id)).toMatchObject({ x: 0.5, y: 0.5 });

    // The mouse: B goes up and to the left by a quarter of the sheet, before A is placed on the middle too.
    const sheet = (await page.getByText("No picture for this floor yet").boundingBox())!;
    const from = (await chip(page, 1).boundingBox())!;
    const [cx, cy] = [from.x + from.width / 2, from.y + from.height / 2];
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - sheet.width / 8, cy - sheet.height / 8, { steps: 4 });
    await page.mouse.move(cx - sheet.width / 4, cy - sheet.height / 4, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => { const p = await at(b.id); return p ? [p.x, p.y] : null; }).toEqual([expect.closeTo(0.25, 1), expect.closeTo(0.25, 1)]);

    await page.getByRole("button", { name: `Place ${names[0]} on Main floor` }).click();
    await expect.poll(async () => await at(a.id)).toMatchObject({ x: 0.5, y: 0.5 });
    expect(await at(b.id)).toMatchObject({ x: expect.closeTo(0.25, 1), y: expect.closeTo(0.25, 1) });

    // A third one, placed while A is still on the middle, goes beside it instead of on top.
    await page.getByRole("button", { name: `Place ${names[2]} on Main floor` }).click();
    await expect.poll(async () => await at(c.id)).toMatchObject({ x: 0.5, y: 0.62 });

    // The keyboard: arrows move it a step (Shift: a bigger one), several presses are all kept, focus stays on it.
    await chip(page, 0).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    await expect.poll(async () => await at(a.id)).toMatchObject({ x: 0.52, y: 0.55 });
    await expect(chip(page, 0)).toBeFocused();
    await page.reload();
    await open(page);
    await expect(chip(page, 0)).toBeVisible();

    // Delete takes it off the floor and back into the list.
    await chip(page, 0).focus();
    await page.keyboard.press("Delete");
    await expect(page.getByRole("button", { name: `Place ${names[0]} on Main floor` })).toBeVisible();
    await expect.poll(async () => (await saved()).map((p) => p.screenId).sort((x) => (x === b.id ? -1 : 1))).toEqual([b.id, c.id]);

    // A picture per theme: each shows in its own, and the one left after removing the other shows in both.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+Kv3gAAAABJRU5ErkJggg==", "base64");
    for (const theme of ["light", "dark"]) {
      await page.locator("label", { hasText: `${theme} mode picture` }).locator("input").setInputFiles({ name: `${theme}.png`, mimeType: "image/png", buffer: png });
      await expect(page.getByRole("button", { name: `Remove the ${theme} mode picture` })).toBeVisible();
    }
    const picture = page.getByRole("img", { name: "Plan of Main floor" });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await expect(picture).toHaveAttribute("src", /theme=light/);
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(picture).toHaveAttribute("src", /theme=dark/);
    await page.getByRole("button", { name: "Remove the dark mode picture" }).click();
    await expect(picture).toHaveAttribute("src", /theme=light/);
    await expect(picture).toBeVisible();

    // Out of edit mode nothing can be changed, a screen says what it shows and opens its page.
    await page.getByRole("button", { name: "Done editing" }).click();
    await expect(page.getByText("Screens not on a floor")).toHaveCount(0);
    await expect(page.locator("input[type=file]")).toHaveCount(0);
    const link = page.getByRole("link", { name: new RegExp(`^\\[e2e\\] Plan B ${stamp}, `) });
    await link.hover();
    await expect(page.getByRole("tooltip")).toContainText(names[1]!);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/signage/screens/${b.id}$`));
    await page.goBack();
    await open(page);

    // The menu opens from the keyboard; Escape closes it and gives the focus back.
    const trigger = page.getByRole("button", { name: /^Building: / });
    await page.mouse.move(0, 0);
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("group", { name: "Buildings" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "Buildings" })).toHaveCount(0);
    await expect(trigger).toBeFocused();

    const storageState = await page.context().storageState();
    const bad: string[] = [];
    for (const colorScheme of ["light", "dark"] as const) {
      for (const width of [1280, 390]) {
        const ctx = await browser.newContext({ baseURL: new URL(page.url()).origin, storageState, colorScheme, viewport: { width, height: 844 } });
        await ctx.addInitScript((s) => localStorage.setItem("theme", s), colorScheme);
        const p = await ctx.newPage();
        await open(p);
        await expect(chip(p, 1)).toBeVisible();
        for (const menu of [false, true]) {
          if (menu) await p.getByRole("button", { name: /^Building: / }).click();
          const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
          bad.push(...r.violations.map((v) => `${colorScheme} ${width} ${menu ? "menu " : ""}${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`));
        }
        // View mode, with the hover card open.
        await p.reload();
        await p.getByRole("button", { name: /^Building: / }).click();
        await p.getByRole("button", { name: new RegExp(`^\\[e2e\\] Hall ${stamp}`) }).click();
        await p.getByRole("link", { name: new RegExp(`^\\[e2e\\] Plan B ${stamp}, `) }).focus();
        const view = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
        bad.push(...view.violations.map((v) => `${colorScheme} ${width} view ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`));
        const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (wide > 0) bad.push(`${colorScheme} ${width}: the page scrolls sideways by ${wide}px`);
        await ctx.close();
      }
    }
    expect(bad).toEqual([]);
  } finally {
    await api.delete(`/api/signage/floorplan/buildings/${building.id}`);
    await api.delete(`/api/signage/screens/${a.id}`);
    await api.delete(`/api/signage/screens/${b.id}`);
    await api.delete(`/api/signage/screens/${c.id}`);
  }
});
