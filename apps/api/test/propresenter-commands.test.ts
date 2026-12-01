import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PROPRESENTER_LAYERS, PropresenterService } from "../src/propresenter/propresenter.service";
import { lanAddress } from "./lan-address";

/**
 * The commands against a stand-in that behaves like ProPresenter's API: GET only, an empty 204, 404 for anything else.
 * Nothing reaches a real ProPresenter.
 */
const DECK = "60693093-3b0d-4356-9ce0-8a5430f4055b";

describe.skipIf(!lanAddress())("ProPresenter commands", () => {
  let server: Server;
  let pp: PropresenterService;
  let seen: string[] = [];
  let total = 2;
  let playlist: string | null | undefined = null;
  const known = new Set(["/v1/presentation/active/1/trigger", "/v1/trigger/next", "/v1/trigger/previous", ...PROPRESENTER_LAYERS.map((l) => `/v1/clear/layer/${l}`)]);

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === "/v1/presentation/active") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ presentation: { id: { uuid: DECK, name: "Song" }, groups: [{ uuid: "g", name: "Verse", slides: [{ text: "a" }, { text: "b" }] }] } }));
      }
      if (req.url === `/v1/presentation/${DECK}/thumbnail/0?quality=400`) {
        res.writeHead(200, { "content-type": "image/jpeg" });
        return res.end(Buffer.from([0xff, 0xd8, 0xff]));
      }
      if (req.url === `/v1/presentation/${DECK}/thumbnail/1?quality=400`) {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end("<script>");
      }
      if (req.url === "/v1/presentation/slide_index") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ presentation_index: { index: 0, total_cues: total, presentation_id: { uuid: DECK } } }));
      }
      if (req.url === "/v1/playlist/active") {
        if (playlist === undefined) return res.writeHead(500).end();
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ presentation: { playlist: playlist && { name: playlist }, playlist_item: null } }));
      }
      res.writeHead(req.method === "GET" && known.has(req.url ?? "") ? 204 : 404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, lanAddress()!, resolve));
    const port = (server.address() as { port: number }).port;
    const settings: Record<string, unknown> = { "propresenter.host": lanAddress(), "propresenter.port": port };
    pp = new PropresenterService({ get: async (k: string) => settings[k] } as never);
  });
  afterAll(() => {
    server?.close();
  });
  beforeEach(() => {
    seen = [];
  });

  it("triggers next and previous", async () => {
    await expect(pp.next()).resolves.toEqual({ ok: true });
    await expect(pp.previous()).resolves.toEqual({ ok: true });
    expect(seen).toEqual(["GET /v1/trigger/next", "GET /v1/trigger/previous"]);
  });

  it("shows a slide only while the same presentation is active and has it", async () => {
    const { version } = (await pp.deck())!;
    await expect(pp.triggerCue(DECK, 1, version)).resolves.toEqual({ ok: true });
    expect(seen.at(-1)).toBe("GET /v1/presentation/active/1/trigger");
    seen = [];
    await expect(pp.triggerCue("00000000-0000-0000-0000-000000000000", 1, version)).rejects.toThrow(/another presentation/);
    await expect(pp.triggerCue(DECK, 2, version)).rejects.toThrow(/changed/);
    await expect(pp.triggerCue(DECK, 1, "old")).rejects.toThrow(/changed/);
    total = 5;
    await expect(pp.triggerCue(DECK, 1, version)).rejects.toThrow(/different number/);
    total = 2;
    expect(seen.filter((r) => r.includes("trigger"))).toEqual([]);
  });

  it("never clicks a slide while a playlist is playing, or when it cannot tell", async () => {
    playlist = "Sunday";
    const { version, playlist: shown } = (await pp.deck())!;
    expect(shown).toBe("Sunday");
    await expect(pp.triggerCue(DECK, 1, version)).rejects.toThrow(/playlist/);
    playlist = undefined;
    await expect(pp.deck()).resolves.toMatchObject({ playlist: null });
    await expect(pp.triggerCue(DECK, 1, version)).rejects.toThrow(/did not say/);
    expect(seen.filter((r) => r.includes("trigger"))).toEqual([]);
    playlist = null;
  });

  it("passes on a slide's picture, and nothing that is not one", async () => {
    await expect(pp.thumbnail(DECK, 0)).resolves.toMatchObject({ type: "image/jpeg" });
    await expect(pp.thumbnail(DECK, 1)).rejects.toThrow(/picture/);
    await expect(pp.thumbnail("../../trigger/next", 0)).rejects.toThrow(/No such slide/);
  });

  it("clears every layer", async () => {
    await expect(pp.clearAll()).resolves.toEqual({ ok: true });
    expect([...seen].sort()).toEqual([
      "GET /v1/clear/layer/announcements",
      "GET /v1/clear/layer/audio",
      "GET /v1/clear/layer/media",
      "GET /v1/clear/layer/messages",
      "GET /v1/clear/layer/props",
      "GET /v1/clear/layer/slide",
      "GET /v1/clear/layer/video_input",
    ]);
  });
});
