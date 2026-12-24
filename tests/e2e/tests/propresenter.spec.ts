import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Several ProPresenter computers (docs/propresenter.md), with two stand-ins served by this test: which one a click reaches is
// the point. Every address used here names a stand-in, so a real ProPresenter on the install is never sent anything.
const TEST_USER = "regression-test@local";
const PASSWORDS = ["regression-changed-pwd-1", "regression-default-pwd"];
const STAMP = Date.now();
const NAMES = [`E2E Sanctuary ${STAMP}`, `E2E Youth ${STAMP}`] as const;

async function signIn(page: Page, password: string): Promise<boolean> {
  await page.goto("/signin");
  await page.getByLabel("Email or username").fill(TEST_USER);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/signin") || u.search.includes("error="), { timeout: 15_000 });
  if (page.url().includes("/change-password")) {
    await page.getByLabel("New password").fill(PASSWORDS[0]!);
    await page.getByLabel("Confirm password").fill(PASSWORDS[0]!);
    await Promise.all([page.waitForURL(/\/signin/, { timeout: 15_000 }), page.getByRole("button", { name: /save new password/i }).click()]);
    return signIn(page, PASSWORDS[0]!);
  }
  return !page.url().includes("/signin");
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

function lanAddress(): string {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  throw new Error("no LAN address to serve the stand-ins on");
}

/** Answers like ProPresenter for one open song of two slides, and notes the commands. */
async function standIn(song: string, sent: string[]): Promise<{ server: Server; port: number }> {
  const uuid = `60693093-3b0d-4356-9ce0-${song.length.toString().padStart(12, "0")}`;
  const server = createServer((req, res) => {
    const json = (v: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
    const url = req.url ?? "";
    if (url === "/version") return json({ name: "Stand-in", version: "21.4" });
    if (url === "/v1/presentation/active") return json({ presentation: { id: { uuid, name: song }, groups: [{ uuid: "g", name: "Verse", slides: [{ text: "one" }, { text: "two" }] }] } });
    if (url === "/v1/presentation/slide_index") return json({ presentation_index: { index: 0, total_cues: 2, presentation_id: { uuid } } });
    if (url === "/v1/playlist/active") return json({ presentation: { playlist: null, playlist_item: null } });
    if (url === "/v1/timers/current") return json([{ id: { uuid: "timer-1", name: `Live feed of ${song}` }, state: "stopped" }]);
    if (/trigger|clear/.test(url)) sent.push(url);
    return res.writeHead(/trigger|clear/.test(url) ? 204 : 404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, lanAddress(), resolve));
  return { server, port: (server.address() as { port: number }).port };
}

test.use({ actionTimeout: 15_000 });

test("two ProPresenters: added on the settings page, chosen on the page, and a click reaches only the chosen one", async ({ page }) => {
  test.setTimeout(120_000);
  const sent: [string[], string[]] = [[], []];
  const one = await standIn("Amazing Grace", sent[0]);
  const two = await standIn("Be Thou My Vision", sent[1]);
  if (!(await signIn(page, PASSWORDS[0]!))) expect(await signIn(page, PASSWORDS[1]!)).toBe(true);
  const machines = async () => ((await (await page.request.get("/api/propresenter/machines")).json()) as Array<{ id: string; name: string }>).filter((m) => (NAMES as readonly string[]).includes(m.name));
  let screen: string | null = null;
  try {
    await page.goto("/propresenter/settings");
    for (const [i, s] of [one, two].entries()) {
      await page.getByRole("button", { name: "Add a ProPresenter" }).click();
      const form = page.getByRole("dialog", { name: "Add a ProPresenter" });
      await form.getByLabel(/^Name/).fill(NAMES[i]!);
      await form.getByLabel("Host name or address").fill(lanAddress());
      await form.getByLabel("Port").fill(String(s.port));
      if (i === 0) {
        await form.getByLabel("Password").fill("e2e-secret");
        await form.getByRole("button", { name: "Test connection" }).click();
        await expect(form.getByRole("status")).toHaveText(/Connected to .*Stand-in 21\.4/);
        await axe(page);
      }
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form).toHaveCount(0);
      await expect(page.getByText(NAMES[i]!, { exact: true })).toBeVisible();
    }
    await axe(page);
    // A new address with the saved password is refused, in words.
    await page.getByRole("button", { name: `Edit ${NAMES[0]}` }).click();
    const edit = page.getByRole("dialog", { name: `Edit ${NAMES[0]}` });
    await edit.getByLabel("Port").fill("1");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit.getByText(/enter the password again/i)).toBeVisible();
    await page.keyboard.press("Escape");

    const ids = NAMES.map(async (n) => (await machines()).find((m) => m.name === n)!.id);
    const [a, b] = (await Promise.all(ids)) as [string, string];

    await page.goto(`/propresenter?machine=${a}`);
    await expect(page.getByRole("heading", { name: "Amazing Grace" })).toBeVisible();
    await expect(page.getByText(`Connected to ${NAMES[0]}`)).toBeVisible();
    await page.getByRole("button", { name: `Unlock ${NAMES[0]}` }).click();
    await axe(page);
    await page.getByRole("button", { name: "Next" }).click();
    await expect.poll(() => sent[0]).toEqual(["/v1/trigger/next"]);

    // Choosing the other one shows its song, locked again.
    await page.getByRole("navigation", { name: "ProPresenter computers" }).getByRole("link", { name: NAMES[1] }).click();
    await expect(page.getByRole("heading", { name: "Be Thou My Vision" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
    await page.getByRole("button", { name: `Unlock ${NAMES[1]}` }).click();
    await page.getByRole("button", { name: "Previous" }).click();
    await expect.poll(() => sent[1]).toEqual(["/v1/trigger/previous"]);
    expect(sent[0]).toEqual(["/v1/trigger/next"]);

    // Naming none is refused, and nothing is sent.
    expect((await page.request.post("/api/propresenter/next")).status()).toBe(400);
    expect([sent[0].length, sent[1].length]).toEqual([1, 1]);

    // A screen follows a timer of one of them; the list is grouped by computer.
    const made = await page.request.post("/api/signage/screens", { data: { name: `E2E timer screen ${STAMP}`, tvControl: "cec", hdmiInput: "InputHDMI1", liveInput: "InputHDMI2" } });
    expect(made.status()).toBe(201);
    screen = ((await made.json()) as { id: string }).id;
    await page.goto(`/signage/screens/${screen}`);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const timer = page.getByLabel("Follow a ProPresenter timer");
    await expect(timer.locator(`optgroup[label="${NAMES[1]}"] option`)).toHaveText("Live feed of Be Thou My Vision");
    await timer.selectOption(`${b}/timer-1`);
    await axe(page);
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(`Timer "Live feed of Be Thou My Vision" on ${NAMES[1]}: stopped.`)).toBeVisible({ timeout: 15_000 });

    // It cannot be removed while the screen follows it.
    await page.goto("/propresenter/settings");
    await page.getByRole("button", { name: `Remove ${NAMES[1]}` }).click();
    const remove = page.getByRole("dialog", { name: `Remove ${NAMES[1]}?` });
    await remove.getByRole("button", { name: "Remove" }).click();
    await expect(remove.getByText(/follows a timer on this ProPresenter/)).toBeVisible();
    await axe(page);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: `Remove ${NAMES[0]}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText(NAMES[0], { exact: true })).toHaveCount(0);
  } finally {
    if (screen) await page.request.delete(`/api/signage/screens/${screen}`);
    for (const m of await machines()) await page.request.delete(`/api/propresenter/machines/${m.id}`);
    one.server.close();
    two.server.close();
  }
});
