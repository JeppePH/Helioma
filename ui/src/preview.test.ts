import { expect, it } from "vitest";
import { parsePreview } from "./preview";

it("parses the engine's preview format", () => {
  // 2 fixtures: "a" with 1 pixel, "bc" with 2 pixels.
  const bytes = [2, 0, 0, 0, 1, 97, 1, 0, 0, 0, 2, 98, 99, 2, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const p = parsePreview(new Uint8Array(bytes).buffer);
  expect([...p.get("a")!]).toEqual([1, 2, 3]);
  expect([...p.get("bc")!]).toEqual([4, 5, 6, 7, 8, 9]);
});
