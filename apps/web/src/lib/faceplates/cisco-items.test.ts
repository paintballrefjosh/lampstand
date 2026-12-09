import { describe, expect, it } from "vitest";
import type { CiscoPortRow } from "@lampstand/shared";
import { FACEPLATE_LAYOUTS } from "./layouts";
import { ciscoFaceItems, stackMembers } from "./cisco-items";

const layout = FACEPLATE_LAYOUTS.find((l) => l.id === "cisco-c3850-48")!;
const port = (portId: string, id = portId) => ({ id, portId, operStatus: "up" }) as unknown as CiscoPortRow;

describe("stack members", () => {
  it("lists the member numbers", () => {
    expect(stackMembers([port("Gi2/0/1"), port("Gi1/0/1"), port("Po1")])).toEqual([1, 2]);
  });
  it("maps a former member 2 switch onto the picture", () => {
    const items = ciscoFaceItems([port("Gi2/0/5"), port("Gi2/1/1"), port("Po1")], layout);
    expect(items.find((i) => i.label === "Gi2/0/5")?.slot).toBe("5");
    expect(items.find((i) => i.label === "Gi2/1/1")?.slot).toBe("m1");
    expect(items.find((i) => i.label === "Po1")?.slot).toBeNull();
  });
  it("shows the chosen member of a real stack, the other one goes to the strip", () => {
    const ports = [port("Gi1/0/5"), port("Gi2/0/5")];
    expect(ciscoFaceItems(ports, layout, 2).map((i) => i.slot)).toEqual([null, "5"]);
    expect(ciscoFaceItems(ports, layout).map((i) => i.slot)).toEqual(["5", null]);
  });
});
