import { describe, expect, it } from "vitest";
import { parseContent, parsePreview } from "./preview";

it("parses the engine's preview format", () => {
  // 2 fixtures: "a" with 1 pixel, "bc" with 2 pixels.
  const bytes = [2, 0, 0, 0, 1, 97, 1, 0, 0, 0, 2, 98, 99, 2, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const p = parsePreview(new Uint8Array(bytes).buffer);
  expect([...p.get("a")!]).toEqual([1, 2, 3]);
  expect([...p.get("bc")!]).toEqual([4, 5, 6, 7, 8, 9]);
});

describe("parseContent", () => {
  it("reads size, box and pixels", () => {
    const buf = new ArrayBuffer(20 + 6);
    const v = new DataView(buf);
    v.setUint16(0, 2, true);
    v.setUint16(2, 1, true);
    [100, 50, 400, 200].forEach((n, i) => v.setFloat32(4 + i * 4, n, true));
    new Uint8Array(buf, 20).set([1, 2, 3, 4, 5, 6]);
    const img = parseContent(buf);
    expect(img?.cols).toBe(2);
    expect(img?.rows).toBe(1);
    expect([img?.x, img?.y, img?.w, img?.h]).toEqual([100, 50, 400, 200]);
    expect(Array.from(img!.rgb)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
