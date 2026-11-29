import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AddressInfo } from "node:net";
import { Server } from "ssh2";
import { sshShell } from "../src/cisco/ssh";
import { testHostKey } from "./helpers/ssh-host-key";

/**
 * A switch saving its configuration the way NX-OS does: a progress bar that stops, ending in `#`, for longer than the
 * runner waits for quiet, and only then "Copy complete" and the prompt.
 */
function startServer() {
  const pair = testHostKey();
  const server = new Server({ hostKeys: [pair.private] }, (client) => {
    client.on("authentication", (ctx) => ctx.accept());
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("pty", (acceptPty) => acceptPty?.());
        session.on("shell", (acceptShell) => {
          const stream = acceptShell();
          stream.write("sw1#");
          stream.on("data", (d: Buffer) => {
            if (!d.toString().startsWith("copy ")) return void stream.write("\r\nsw1#");
            stream.write("[##########");
            setTimeout(() => stream.write("##########] 100%\r\nCopy complete.\r\nsw1#"), 5000);
          });
        });
      });
    });
    client.on("error", () => undefined);
  });
  const port = new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
  return { server, port };
}

describe("waiting for a slow command", () => {
  const s = startServer();
  let port = 0;
  beforeAll(async () => {
    port = await s.port;
  });
  afterAll(() => s.server.close());

  it("stays connected through a pause that looks like a prompt", async () => {
    const output = await sshShell({ host: "127.0.0.1", port, username: "u", password: "p", timeoutMs: 5000 }, ["copy running-config startup-config"], {
      until: (o) => /Copy complete[\s\S]*#\s*$/.test(o),
      timeoutMs: 20_000,
    });
    expect(output).toContain("Copy complete.");
  }, 30_000);
});
