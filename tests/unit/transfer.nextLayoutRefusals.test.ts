import { describe, expect, it } from "vitest";
import { nextDepositWhy } from "@/lib/transfer/nextLayoutRefusals";

describe("why a deposit refused on the next layout was not credited", () => {
  it("is said in plain words for the codes only that layout gives", () => {
    expect(nextDepositWhy(6194)).toMatch(/takes no deposits into accounts right now/);
    expect(nextDepositWhy(6306)).toMatch(/settling funding after a pause/);
    expect(nextDepositWhy(6313)).toMatch(/changed a setting/);
  });

  it("is nothing for any other code", () => {
    expect(nextDepositWhy(6150)).toBeNull();
    expect(nextDepositWhy(194)).toBeNull();
    expect(nextDepositWhy(null)).toBeNull();
  });
});
