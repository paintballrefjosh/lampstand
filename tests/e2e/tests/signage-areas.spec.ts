import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Playlist folders and editing for chosen areas (docs/signage.md "Editing only some screens"). The regression account (an
// admin) makes a viewer with a group, gives the group one screen and one folder on the settings page, and the viewer then
// finds the buttons there and nowhere else. No Pi and no TV is involved. Everything made is removed.
const TEST_USER = "regression-test@local";
const PASSWORDS = ["regression-changed-pwd-1", "regression-default-pwd"];
const STAMP = Date.now();
const VIEWER = { email: `e2e-areas-${STAMP}@local.test`, password: "e2e-areas-pw-1234" };

async function signIn(page: Page, email: string, password: string): Promise<boolean> {
  await page.goto("/signin");
  await page.getByLabel("Email or username").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/signin") || u.search.includes("error="), { timeout: 15_000 });
  if (page.url().includes("/change-password")) {
    await page.getByLabel("New password").fill(PASSWORDS[0]!);
    await page.getByLabel("Confirm password").fill(PASSWORDS[0]!);
    await Promise.all([page.waitForURL(/\/signin/, { timeout: 15_000 }), page.getByRole("button", { name: /save new password/i }).click()]);
    return signIn(page, email, PASSWORDS[0]!);
  }
  return !page.url().includes("/signin");
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("signage: a viewer's group is given a screen and a folder, and changes only those", async ({ page, browser }) => {
  test.setTimeout(150_000);
  if (!(await signIn(page, TEST_USER, PASSWORDS[0]!))) await signIn(page, TEST_USER, PASSWORDS[1]!);
  const me = await (await page.request.get("/api/me")).json();
  test.skip(!me.permissions?.includes("signage:admin") || !me.permissions?.includes("user:admin"), "the regression account is not an admin here");
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(path, { data });
    expect(r.status(), `${path}: ${await r.text()}`).toBeLessThan(300);
    return r.json();
  };
  const undo: Array<() => Promise<unknown>> = [];
  const later = (method: "delete" | "post", path: string) => undo.unshift(() => page.request[method](path));
  try {
    const folder = await post("/api/signage/playlist-folders", { name: `[e2e] Folder ${STAMP}` });
    later("delete", `/api/signage/playlist-folders/${folder.id}`);
    const own = await post("/api/signage/playlists", { name: `[e2e] Own ${STAMP}` });
    later("delete", `/api/signage/playlists/${own.id}`);
    const other = await post("/api/signage/playlists", { name: `[e2e] Other ${STAMP}` });
    later("delete", `/api/signage/playlists/${other.id}`);
    // Made after the playlists, so removed before them: a playlist in a schedule entry cannot be deleted, and the entry goes with its screen.
    const youth = await post("/api/signage/screens", { name: `[e2e] Youth ${STAMP}` });
    later("delete", `/api/signage/screens/${youth.id}`);
    const foyer = await post("/api/signage/screens", { name: `[e2e] Foyer ${STAMP}` });
    later("delete", `/api/signage/screens/${foyer.id}`);

    const user = await post("/api/v1/users", { email: VIEWER.email, displayName: "Areas Viewer", password: VIEWER.password, sendInvite: false, sendWelcomeEmail: false, mustChangePassword: false });
    later("post", `/api/v1/users/${user.id}/hard-delete`);
    later("delete", `/api/v1/users/${user.id}`);
    const group = await post("/api/v1/groups", { name: `e2e-areas-${STAMP}`, description: "e2e" });
    later("delete", `/api/v1/groups/${group.id}`);
    expect((await page.request.put(`/api/v1/groups/${group.id}/module-access`, { data: { access: { signage: "user" } } })).ok()).toBe(true);
    await post(`/api/v1/groups/${group.id}/members`, { userId: user.id });

    // A playlist is filed by dragging it onto a folder.
    await page.goto("/signage/playlists");
    const tree = page.getByRole("navigation", { name: "Folders" });
    await page.getByRole("listitem").filter({ has: page.getByRole("link", { name: own.name }) }).last().dragTo(tree.getByRole("link", { name: folder.name }));
    await expect(page.getByText(`Moved ${own.name} to ${folder.name}.`)).toBeVisible();
    await axe(page);

    // The areas are ticked on the settings page.
    await page.goto("/signage/settings");
    await page.getByRole("link", { name: "Who may change what" }).click();
    const card = page.getByRole("region", { name: group.name });
    await expect(card.getByText("Only looks.")).toBeVisible();
    await card.getByRole("checkbox", { name: youth.name }).check();
    await card.getByRole("checkbox", { name: folder.name }).check();
    await card.getByRole("button", { name: `Save ${group.name}` }).click();
    await expect(card.getByText("Saved.")).toBeVisible();
    await expect(card.getByText("May change 2 areas.")).toBeVisible();
    await axe(page);

    const ctx = await browser.newContext({ baseURL: new URL(page.url()).origin });
    const v = await ctx.newPage();
    expect(await signIn(v, VIEWER.email, VIEWER.password)).toBe(true);
    const vme = await (await v.request.get("/api/me")).json();
    test.skip(vme.permissions.includes("signage:write:any"), "every account may change Signage on this install");

    await v.goto(`/signage/playlists/${other.id}`);
    await expect(v.getByRole("heading", { name: other.name })).toBeVisible();
    await expect(v.getByRole("button", { name: "Add media from library" })).toHaveCount(0);
    await v.goto(`/signage/playlists/${own.id}`);
    await expect(v.getByRole("button", { name: "Add media from library" })).toBeVisible();

    await v.goto(`/signage/screens/${foyer.id}`);
    await expect(v.getByRole("heading", { name: `Schedule for ${foyer.name}` })).toBeVisible();
    await expect(v.getByRole("button", { name: "Add on this day" })).toHaveCount(0);
    await v.goto(`/signage/screens/${youth.id}`);
    await expect(v.getByRole("button", { name: "Add on this day" })).toBeVisible();

    await v.goto("/signage/schedules");
    await v.getByRole("button", { name: "Add to the schedule" }).click();
    await expect(v.getByRole("button", { name: "Notice on every screen now" })).toHaveCount(0);
    const dialog = v.getByRole("dialog");
    await expect(dialog.getByLabel("Screens").locator("option:not([disabled])")).toHaveText([youth.name]);
    await dialog.getByLabel("Name").fill(`[e2e] Entry ${STAMP}`);
    await dialog.getByLabel("Screens").selectOption({ label: youth.name });
    // Any playlist may play on their own screen.
    await dialog.getByLabel("Playlist").selectOption({ value: other.id });
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await v.getByRole("button", { name: "List" }).click();
    await expect(v.getByRole("button", { name: `Edit [e2e] Entry ${STAMP}` })).toBeVisible();
    await axe(v);
    await v.setViewportSize({ width: 390, height: 844 });
    await v.goto("/signage/playlists");
    await expect(v.getByText("change the ones in your own folders")).toBeVisible();
    await axe(v);
    await ctx.close();
  } finally {
    for (const f of undo) await f();
  }
});
