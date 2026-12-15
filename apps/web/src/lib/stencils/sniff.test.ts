import { describe, expect, it } from "vitest";
import { sniffPicture } from "./sniff";

const text = (s: string) => new TextEncoder().encode(s);

describe("sniffPicture: SVG", () => {
  it("finds <svg after a BOM, an XML declaration, comments and a DOCTYPE", () => {
    expect(sniffPicture(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("svg");
    expect(sniffPicture(text('﻿ <?xml version="1.0"?>\n<!-- a --> <!-- b -->\n<!DOCTYPE svg PUBLIC "x">\n<SVG>'))).toBe("svg");
  });
  it("refuses text that is not an SVG", () => {
    expect(sniffPicture(text("<html><svg></svg></html>"))).toBeNull();
    expect(sniffPicture(text("<!-- never closed <svg>"))).toBeNull();
    expect(sniffPicture(text("<svgfoo bar>"))).toBeNull();
  });
  it("is fast on many comment markers (the old pattern backtracked exponentially)", () => {
    const started = performance.now();
    expect(sniffPicture(text(`<!--${"--><!--".repeat(300)}x`))).toBeNull();
    expect(performance.now() - started).toBeLessThan(250);
  });
});
