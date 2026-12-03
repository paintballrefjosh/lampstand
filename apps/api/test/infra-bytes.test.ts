import { describe, expect, it } from "vitest";
import { busiestFilesystem } from "../src/infra/collectors/types";

const fs = (mount: string, sizeBytes: number, usedBytes: number, ignored = false) => ({
  mount,
  sizeBytes,
  usedBytes,
  pct: Math.round((usedBytes / sizeBytes) * 1000) / 10,
  ignored,
});

describe("busiestFilesystem", () => {
  it("returns the fullest filesystem with its mount and bytes", () => {
    expect(busiestFilesystem([fs("/", 1000, 100), fs("/srv", 1000, 900), fs("/boot", 100, 10)])).toEqual({
      mount: "/srv",
      usedBytes: 900,
      totalBytes: 1000,
      pct: 90,
    });
  });

  it("skips ignored mounts, as the disk percentage always has", () => {
    expect(busiestFilesystem([fs("/scratch", 1000, 990, true), fs("/", 1000, 500)])?.mount).toBe("/");
  });

  it("returns null when there is no usable filesystem", () => {
    expect(busiestFilesystem([])).toBeNull();
    expect(busiestFilesystem([fs("/scratch", 1000, 990, true)])).toBeNull();
  });
});
