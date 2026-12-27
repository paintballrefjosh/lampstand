import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Signage in the browser (docs/signage.md). Makes a screen with no Pi and no TV control, a group and an empty playlist
// through the API, walks every page of the module (settings included: they live under /signage, not Admin), opens the
// forms, runs axe, and removes what it made. Nothing reaches a Pi or a TV: no device is set up and nothing is scanned.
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

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const STAMP = Date.now();
const SCREEN = `[e2e] Foyer ${STAMP}`;
const GROUP = `[e2e] Lobby ${STAMP}`;
const PLAYLIST = `[e2e] Welcome ${STAMP}`;

test("signage: every page of the module, its forms and its own settings pages", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAsTestUser(page);
  const api = page.request;
  const me = await (await api.get("/api/me")).json().catch(() => null);
  test.skip(!!me && Array.isArray(me.permissions) && !me.permissions.includes("signage:admin"), "the regression account is not a Signage admin here");

  const made: Array<string> = [];
  const group = await (await api.post("/api/signage/groups", { data: { name: GROUP } })).json();
  made.push(`groups/${group.id}`);
  const playlist = await (await api.post("/api/signage/playlists", { data: { name: PLAYLIST } })).json();
  const screenRes = await api.post("/api/signage/screens", { data: { name: SCREEN, groupIds: [group.id], fallbackPlaylistId: playlist.id } });
  expect(screenRes.status()).toBeLessThan(300);
  const screen = await screenRes.json();
  made.unshift(`screens/${screen.id}`);
  made.push(`playlists/${playlist.id}`);
  try {
    // Screens: the tile, then the screen's page with its "why" and its week.
    await page.goto("/signage");
    await expect(page.getByRole("navigation", { name: "Signage" })).toBeVisible();
    await expect(page.getByRole("link", { name: SCREEN, exact: true })).toBeVisible();
    await axe(page);
    await page.getByRole("button", { name: /add a screen/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await axe(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.getByRole("link", { name: SCREEN, exact: true }).click();
    await page.waitForURL(`**/signage/screens/${screen.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(SCREEN);
    // Its only rule is an empty fallback playlist: the "why" says so instead of claiming there is no fallback.
    await expect(page.getByText(/every rule that applies has nothing to play/i)).toBeVisible();
    await axe(page);

    // Live feed: a CEC screen with a live input and no Pi. The panel and form are walked; NO switch button is pressed.
    const liveRes = await api.patch(`/api/signage/screens/${screen.id}`, { data: { tvControl: "cec", hdmiInput: "InputHDMI1", liveInput: "InputHDMI2" } });
    expect(liveRes.status()).toBe(200);
    const same = await api.patch(`/api/signage/screens/${screen.id}`, { data: { liveInput: "InputHDMI1" } });
    expect(same.status()).toBe(400);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Live feed" })).toBeVisible();
    await expect(page.getByText(/follows no timer/i)).toBeVisible();
    await expect(page.getByText(/no working pi drives this screen/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
    await axe(page);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByLabel("Live feed input")).toHaveValue("InputHDMI2");
    await expect(page.getByLabel("Follow a ProPresenter timer")).toBeVisible();
    await expect(page.getByText(/asking propresenter/i)).toHaveCount(0, { timeout: 15_000 });
    await axe(page);
    await page.keyboard.press("Escape");
    await page.goto("/signage");
    await expect(page.getByRole("region", { name: "Live feed on every screen" })).toBeVisible();
    await axe(page);
    await api.patch(`/api/signage/screens/${screen.id}`, { data: { tvControl: "none", hdmiInput: null, liveInput: null } });

    // Schedule: a month calendar by default; the add form offers the group and the screen, one time or repeating.
    await page.goto("/signage/schedules");
    await expect(page.getByRole("button", { name: "Month" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /^today$/i })).toBeVisible();
    await axe(page);
    await page.getByRole("button", { name: /add to the schedule/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("option", { name: new RegExp(GROUP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })).toHaveCount(1);
    await expect(dialog.getByLabel("Priority")).toHaveValue("3");
    await dialog.getByText("Repeats", { exact: true }).click();
    await dialog.getByLabel("Repeat", { exact: true }).selectOption("monthly");
    await expect(dialog.getByRole("group", { name: /weeks of the month/i })).toBeVisible();
    await axe(page);
    await page.keyboard.press("Escape");

    // The "notice on every screen" form is a one-time entry on All screens, Highest, with TVs switched on.
    await page.getByRole("button", { name: /notice on every screen/i }).click();
    await expect(page.getByRole("dialog").getByLabel("Screens", { exact: true })).toHaveValue("all");
    await expect(page.getByRole("dialog").getByLabel("Priority")).toHaveValue("5");
    await expect(page.getByRole("dialog").getByLabel(/switch the tvs on/i)).toBeChecked();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "List" }).click();
    await expect(page.getByRole("region", { name: /every schedule entry/i })).toBeVisible();
    await axe(page);
    await page.getByRole("button", { name: "Month" }).click();

    // The old Events address lands on the Schedule.
    await page.goto("/signage/events");
    await page.waitForURL("**/signage/schedules");

    await page.goto("/signage/playlists");
    const search = page.getByRole("searchbox", { name: "Search playlists" });
    const found = page.getByRole("link", { name: PLAYLIST, exact: true });
    await expect(found).toBeVisible();
    // The test screen falls back to it, so it is with the active ones.
    await expect(page.getByRole("region", { name: /^Active/ }).getByRole("link", { name: PLAYLIST, exact: true })).toBeVisible();
    await search.fill("no playlist has this name");
    await expect(page.getByText("Nothing matches.")).toBeVisible();
    await search.fill(PLAYLIST.toUpperCase());
    await axe(page);
    await found.click();
    await page.waitForURL(`**/signage/playlists/${playlist.id}`);
    await axe(page);
    // The search is still there on the way back, and the X clears it.
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Playlists" }).click();
    await page.waitForURL("**/signage/playlists");
    await expect(search).toHaveValue(PLAYLIST.toUpperCase());
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(search).toHaveValue("");
    await expect(page.getByRole("button", { name: "Clear search" })).toHaveCount(0);
    await expect(found).toBeVisible();

    for (const path of ["/signage/media", "/signage/power"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await axe(page);
    }

    // Devices: one list, and the Find Pis window (nothing is scanned).
    await page.goto("/signage/devices");
    await expect(page.getByRole("tab")).toHaveCount(0);
    await expect(page.getByLabel("Subnet")).toBeHidden();
    await page.getByRole("button", { name: "Find Pis" }).click();
    const finder = page.getByRole("dialog", { name: "Find Pis" });
    await expect(finder.getByLabel("Subnet")).toBeVisible();
    await expect(finder.getByLabel("Or add addresses")).toBeVisible();
    await axe(page);
    await finder.getByRole("button", { name: "Close" }).click();
    await expect(finder).toBeHidden();

    // Settings live in the module, and the saved setup password never reaches the page.
    await page.goto("/signage/settings");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Signage settings");
    await expect(page.getByText(/ssh-ed25519 /)).toBeVisible();
    await axe(page);
    await page.getByRole("link", { name: "Security settings" }).click();
    await page.waitForURL("**/signage/security");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Security settings");
    await axe(page);
    // The API answers a saved secret with a placeholder, even to an admin.
    const saved = await api.get("/api/v1/settings/signage.setup_password");
    expect([null, "********"]).toContain(((await saved.json()) as { value?: unknown }).value);
    const html = await page.content();
    expect(html).not.toMatch(/PRIVATE KEY/);
  } finally {
    for (const p of made) await api.delete(`/api/signage/${p}`, { timeout: 15_000 }).catch(() => undefined);
  }
});

// A 2 x 2 PNG: enough for the library to take it.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");

test("signage: the folder tree, moving media by drag and drop, and a playlist that saves as it is edited", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAsTestUser(page);
  const api = page.request;
  const me = await (await api.get("/api/me")).json().catch(() => null);
  test.skip(!!me && Array.isArray(me.permissions) && !me.permissions.includes("signage:admin"), "the regression account is not a Signage admin here");

  const folder = await (await api.post("/api/signage/folders", { data: { name: `[e2e] Folder ${STAMP}`, parentId: null } })).json();
  const inner = await (await api.post("/api/signage/folders", { data: { name: "Inner", parentId: folder.id } })).json();
  const empty = await (await api.post("/api/signage/folders", { data: { name: `[e2e] Empty ${STAMP}`, parentId: null } })).json();
  const up = await api.post("/api/v1/signage/media", { multipart: { file: { name: `e2e-${STAMP}.png`, mimeType: "image/png", buffer: PNG } } });
  expect(up.status()).toBeLessThan(300);
  const media = await up.json();
  const playlist = await (await api.post("/api/signage/playlists", { data: { name: `[e2e] Tree ${STAMP}` } })).json();
  const items = async () => (await (await api.get(`/api/signage/playlists/${playlist.id}`)).json()).items as Array<{ durationS: number | null; folderId: string | null; enabled: boolean }>;
  const folderOf = async () => ((await (await api.get("/api/signage/media")).json()) as Array<{ id: string; folderId: string | null }>).find((m) => m.id === media.id)!.folderId;
  try {
    await page.goto("/signage/media");
    const tree = page.getByRole("navigation", { name: "Folders" });
    await expect(tree.getByRole("link", { name: /Inner/ })).toBeVisible();
    await axe(page);
    const toggle = tree.getByRole("button", { name: `Folders in ${folder.name}` });
    await toggle.click();
    await expect(tree.getByRole("link", { name: /Inner/ })).toBeHidden();
    await toggle.click();

    // Dragged onto a folder inside another: moved there, and nothing is uploaded.
    const tile = page.getByRole("list", { name: "Media" }).getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: `Select ${media.name}` }) });
    await tile.dragTo(tree.getByRole("link", { name: /Inner/ }));
    await expect(page.getByText(`Moved 1 file to ${folder.name} / Inner.`)).toBeVisible();
    expect(await folderOf()).toBe(inner.id);
    await tree.getByRole("link", { name: /Inner/ }).click();
    await expect(tile).toBeVisible();
    // And back to the top level.
    await tile.dragTo(tree.getByRole("link", { name: /All media/ }));
    await expect.poll(folderOf).toBeNull();

    await page.goto(`/signage/playlists/${playlist.id}`);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Add media from library" }).click();
    await page.getByRole("checkbox", { name: `Add the whole folder ${empty.name}` }).check();
    await page.getByRole("button", { name: "Add 1" }).click();
    await expect(page.getByText(/empty folder: nothing plays from it/i)).toBeVisible();
    await expect(page.getByText(/the folder .* is empty/i)).toHaveCount(0);
    await expect.poll(async () => (await items()).length).toBe(1);

    // Resting the mouse on a picture shows it larger; an item with no picture (the empty folder) has nothing to show.
    const converted = async () => ((await (await api.get("/api/signage/media")).json()) as Array<{ id: string; hasThumb: boolean }>).find((m) => m.id === media.id)?.hasThumb;
    await expect.poll(converted, { timeout: 30_000 }).toBe(true);
    await page.getByRole("button", { name: "Add media from library" }).click();
    await page.getByRole("list", { name: "Files" }).getByText(media.name).click();
    await page.getByRole("button", { name: "Add 1" }).click();
    // Saving takes away the "nothing plays" warning above the list, which moves the rows: wait for that before pointing at one.
    await expect.poll(async () => (await items()).length).toBe(2);
    await expect(page.getByText(/Nothing in this playlist plays today/)).toHaveCount(0);
    const small = page.locator(`main ol img[src*="${media.id}"]`);
    await small.hover();
    const large = page.getByTestId("media-preview");
    await expect(large.locator('img[src$="/file"]')).toBeVisible();
    expect((await large.boundingBox())!.width).toBeGreaterThan((await small.boundingBox())!.width * 1.8);
    await page.getByRole("heading", { level: 1 }).hover();
    await expect(large).toHaveCount(0);
    await page.getByRole("button", { name: `Remove ${media.name} from the playlist` }).click();
    await expect.poll(async () => (await items()).length).toBe(1);

    // The pill leaves an item out without removing it.
    await page.getByRole("button", { name: /^Enabled: / }).click();
    await expect(page.getByRole("button", { name: /^Disabled: / })).toHaveText("Disabled");
    await expect.poll(async () => (await items())[0]!.enabled).toBe(false);
    await page.getByRole("button", { name: /^Disabled: / }).click();
    await expect.poll(async () => (await items())[0]!.enabled).toBe(true);

    // A typed time is saved without leaving the field, and survives a reload.
    await page.getByLabel("Picture time (s)").fill("12");
    await expect.poll(async () => (await items())[0]!.durationS).toBe(12);
    await page.reload();
    await expect(page.getByLabel("Picture time (s)")).toHaveValue("12");
    await axe(page);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Description").fill("Lobby loop");
    await dialog.getByLabel("Default picture time (s)").fill("20");
    await axe(page);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Lobby loop")).toBeVisible();
    // Editing the details leaves the items alone.
    expect((await items())[0]!.durationS).toBe(12);

    await page.getByRole("button", { name: /^Remove .* from the playlist$/ }).click();
    await expect.poll(async () => (await items()).length).toBe(0);

    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete playlist" }).click();
    await page.waitForURL("**/signage/playlists");
  } finally {
    for (const p of [`playlists/${playlist.id}`, `media/${media.id}`, `folders/${inner.id}`, `folders/${folder.id}`, `folders/${empty.id}`]) await api.delete(`/api/signage/${p}`, { timeout: 15_000 }).catch(() => undefined);
  }
});
