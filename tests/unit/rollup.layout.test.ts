import { describe, expect, it } from "vitest";
import {
  LAYOUT_CHANGED_REASON,
  LAYOUT_FRESH_MS,
  MOVING_NOTICE,
  MOVING_REASON,
  layoutOfWord,
  watchLayout,
} from "@/lib/rollup/layout";
import { LAYOUT_WORD } from "@/lib/rollup/sdkNext";

describe("which layout the exchange is on", () => {
  it("names each layout word, and anything else as unknown", () => {
    expect(layoutOfWord(LAYOUT_WORD.current)).toBe("current");
    expect(layoutOfWord(LAYOUT_WORD.next)).toBe("next");
    expect(layoutOfWord(LAYOUT_WORD.moving)).toBe("moving");
    expect(layoutOfWord(0x3258574e)).toBe("unknown");
    expect(layoutOfWord(0)).toBe("unknown");
    expect(layoutOfWord(null)).toBe("unknown");
  });
});

describe("the layout watch", () => {
  const counted = (words: (number | Error)[]) => {
    let reads = 0;
    const read = async () => {
      const word = words[Math.min(reads, words.length - 1)];
      reads += 1;
      if (word instanceof Error) throw word;
      return word;
    };
    return { read, reads: () => reads };
  };

  it("is unknown before its first read", () => {
    const watch = watchLayout(counted([LAYOUT_WORD.current]).read, () => 0);
    expect(watch.layout()).toBe("unknown");
  });

  it("reads once and keeps the answer while it is fresh", async () => {
    let now = 1_000;
    const source = counted([LAYOUT_WORD.current, LAYOUT_WORD.moving]);
    const watch = watchLayout(source.read, () => now);
    expect(await watch.fresh()).toBe("current");
    now += LAYOUT_FRESH_MS - 1;
    expect(await watch.fresh()).toBe("current");
    expect(source.reads()).toBe(1);
    now += 1;
    expect(await watch.fresh()).toBe("moving");
    expect(watch.layout()).toBe("moving");
    expect(source.reads()).toBe(2);
  });

  it("shares one read between callers that ask at once", async () => {
    const source = counted([LAYOUT_WORD.next]);
    const watch = watchLayout(source.read, () => 0);
    const [a, b] = await Promise.all([watch.fresh(), watch.fresh()]);
    expect([a, b]).toEqual(["next", "next"]);
    expect(source.reads()).toBe(1);
  });

  it("calls a failed read unknown rather than keeping a guess", async () => {
    let now = 0;
    const source = counted([LAYOUT_WORD.next, new Error("down")]);
    const watch = watchLayout(source.read, () => now);
    expect(await watch.fresh()).toBe("next");
    now += LAYOUT_FRESH_MS;
    expect(await watch.fresh()).toBe("unknown");
  });

  it("can be told to read again before its answer is old", async () => {
    const source = counted([LAYOUT_WORD.current, LAYOUT_WORD.next]);
    const watch = watchLayout(source.read, () => 0);
    await watch.fresh();
    expect(await watch.refresh()).toBe("next");
  });
});

describe("the words a trader sees while the exchange moves", () => {
  it("say trading is paused, nothing is sent, and exits must be set again", () => {
    for (const text of [MOVING_NOTICE, MOVING_REASON, LAYOUT_CHANGED_REASON]) {
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text.trim().endsWith(".")).toBe(true);
    }
    expect(MOVING_NOTICE).toMatch(/paused for an upgrade/);
    expect(MOVING_NOTICE).toMatch(/take profit/i);
    expect(MOVING_NOTICE).toMatch(/set them again/);
    expect(MOVING_REASON).toMatch(/Nothing was sent/);
  });
});
