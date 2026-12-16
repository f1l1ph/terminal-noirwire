import { test as base, expect } from "@playwright/test";
import { fakeSim } from "./fakeSim";

const THROWS_ON_PURPOSE = "throws on purpose";

/**
 * Declared by a test that raises uncaught errors itself, matching only the
 * messages it throws: `test(title, { annotation: throwsOnPurpose(/^boom$/) }, body)`.
 * Any other uncaught error still fails the test.
 */
export function throwsOnPurpose(messages: RegExp): { type: string; description: string } {
  return { type: THROWS_ON_PURPOSE, description: messages.source };
}

/**
 * The suite's `test`: every spec starts against a fresh fake sim (no
 * traders, no history from the spec before it), and fails if the page threw
 * an uncaught error at any point, even one the page carried on after, other
 * than the ones it declared with `throwsOnPurpose`. The suite runs one spec at
 * a time (playwright.config.ts), so one fake serves them all.
 */
export const test = base.extend<{ freshSim: void; noUncaughtErrors: void }>({
  freshSim: [
    async ({}, use) => {
      await fakeSim.reset();
      await use();
    },
    { auto: true },
  ],
  noUncaughtErrors: [
    async ({ page }, use, testInfo) => {
      const uncaught: Error[] = [];
      page.on("pageerror", (error) => uncaught.push(error));
      await use();
      const declared = testInfo.annotations.flatMap(({ type, description }) =>
        type === THROWS_ON_PURPOSE && description ? [new RegExp(description)] : [],
      );
      const unexpected = uncaught
        .filter((error) => !declared.some((pattern) => pattern.test(error.message)))
        .map((error) => error.stack ?? error.message);
      expect(unexpected, "uncaught errors on the page").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
