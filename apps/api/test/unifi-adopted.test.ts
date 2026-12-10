import { describe, expect, it } from "vitest";
import { adoptedDevices } from "../src/unifi/unifi.service";

describe("adoptedDevices", () => {
  it("drops a device the controller found but has not adopted", () => {
    const list = [
      { mac: "aa", adopted: true, state: 1 },
      { mac: "bb", adopted: false, state: 0 },
      { mac: "cc", state: 1 },
    ];
    expect(adoptedDevices(list).map((d) => d.mac)).toEqual(["aa", "cc"]);
  });
});
