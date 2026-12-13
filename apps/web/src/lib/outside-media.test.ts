import { describe, expect, it } from "vitest";
import { outsideMediaHost } from "./outside-media";

describe("outsideMediaHost", () => {
  it("names the host of an address on another site", () => {
    expect(outsideMediaHost("https://example.org/a.png")).toBe("example.org");
    expect(outsideMediaHost("HTTP://Example.org:8080/a.png?t=video")).toBe("example.org:8080");
    expect(outsideMediaHost("//cdn.example.org/a.png")).toBe("cdn.example.org");
  });

  it("leaves this site's own files and inline data alone", () => {
    for (const src of ["/api/wiki/1/attachments/2", "attachments/x.png", "data:image/png;base64,AAAA", "blob:https://x/1", ""]) {
      expect(outsideMediaHost(src), src).toBeNull();
    }
  });
});
