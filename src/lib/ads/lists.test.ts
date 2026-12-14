import { describe, expect, it } from "vitest";
import { normTerm } from "./lists";

describe("normTerm: the one key search terms merge on (Step 7.9a)", () => {
  it("trims, collapses spaces, lower-cases, applies NFKC and strips zero-width characters", () => {
    const want = "dog seat belts for cars uk";
    for (const v of [
      "  dog seat belts for cars uk ",
      "Dog Seat  Belts for Cars UK",
      "dog seat belts for cars uk", // non-breaking space
      "dog seat​ belts for cars uk", // zero-width space beside a space
      "dog seat be‍lts for cars ﻿uk", // zero-width joiner, BOM
      "ｄｏｇ ｓｅａｔ ｂｅｌｔｓ ｆｏｒ ｃａｒｓ ｕｋ", // full-width (NFKC)
      "dog-seat-belts for cars, UK!",
    ]) expect(normTerm(v)).toBe(want);
  });
  it("a zero-width character inside a word joins it, it doesn't split it", () => {
    expect(normTerm("seat​belts")).toBe("seatbelts");
  });
  it("the 2-pack's two rows (14 Dec 2026) are two searches: \"seat belts\" and \"seatbelts\" differ by a space", () => {
    expect(normTerm("dog seat belts for cars uk")).not.toBe(normTerm("dog seatbelts for cars uk"));
  });
});
