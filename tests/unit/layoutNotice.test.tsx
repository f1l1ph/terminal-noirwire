import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LayoutNotice } from "@/components/LayoutNotice";
import { MOVING_NOTICE } from "@/lib/rollup/layout";

describe("the upgrade notice", () => {
  it("shows only while the exchange is moving", () => {
    expect(renderToStaticMarkup(<LayoutNotice layout="moving" />)).toContain(MOVING_NOTICE);
    for (const layout of ["current", "next", "unknown"] as const) {
      expect(renderToStaticMarkup(<LayoutNotice layout={layout} />)).toBe("");
    }
  });
});
