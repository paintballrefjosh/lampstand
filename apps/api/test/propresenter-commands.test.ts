import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PROPRESENTER_LAYERS, PropresenterService } from "../src/propresenter/propresenter.service";
import { lanAddress } from "./lan-address";

/**
 * The commands against a stand-in that behaves like ProPresenter's API: GET only, an empty 204, 404 for anything else.
 * Nothing reaches a real ProPresenter.
 */
describe.skipIf(!lanAddress())("ProPresenter commands", () => {
  let server: Server;
  let pp: PropresenterService;
  let seen: string[] = [];
  const known = new Set(["/v1/trigger/next", "/v1/trigger/previous", ...PROPRESENTER_LAYERS.map((l) => `/v1/clear/layer/${l}`)]);

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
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
