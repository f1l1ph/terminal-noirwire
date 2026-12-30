import { describe, expect, it } from "vitest";
import { staleReduceOnlyNotice } from "@/lib/trading/sizing";

describe("staleReduceOnlyNotice", () => {
  it("says the price is old and the close may be refused", () => {
    const text = staleReduceOnlyNotice("2 min", false);
    expect(text).toContain("The price is 2 min old.");
    expect(text).toContain("may be refused if the market has moved");
    expect(text).not.toContain("—");
  });

  it("says a close on the next layout fills only against orders that also close a position, so part or all of it may not fill", () => {
    const text = staleReduceOnlyNotice("2 min", true);
    expect(text).toContain("The price is 2 min old.");
    expect(text).toContain("only fills against orders that also close a position");
    expect(text).toContain("part or all of it may not fill");
    expect(text).not.toContain("may be refused if the market has moved");
    expect(text).not.toContain("\u2014");
  });

  it("still reads plainly with no known age", () => {
    expect(staleReduceOnlyNotice(null, false)).toMatch(/^The price is too old\./);
    expect(staleReduceOnlyNotice(null, true)).toMatch(/^The price is too old\./);
  });
});
