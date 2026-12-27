import { expect, it } from "vitest";
import { pageNumber } from "./paging";

it("reads a page number, and takes anything else as the first page", () => {
  expect(pageNumber("3")).toBe(3);
  expect(pageNumber(["2", "5"])).toBe(2);
  for (const bad of [undefined, "", "0", "-1", "1.5", "x", "99999999"]) expect(pageNumber(bad)).toBe(1);
});
