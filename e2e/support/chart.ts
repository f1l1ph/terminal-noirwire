import type { Page } from "@playwright/test";
import { expect } from "./test";

const TOLERANCE_PX = 4;

interface ChartFit {
  containerWidth: number;
  containerHeight: number;
  filledWidth: number;
  filledHeight: number;
}

/**
 * Three animation frames. A ResizeObserver callback runs before the next
 * paint and the chart redraws on the frame after it; a chart that was just
 * torn down would throw on one of these frames too.
 */
export async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }),
  );
}

/** Waits until the chart drew a price history, the venue's or the reference's, so its mark line is on it. */
export async function waitForChartHistory(page: Page): Promise<void> {
  await expect(
    page.getByTitle(/^(SOL\/USD reference price, Coinbase|Venue price history\.)/),
  ).toBeVisible();
}

/**
 * lightweight-charts draws its plot in several canvases side by side inside
 * `[data-testid="market-chart"]` (the main pane, the price-axis strip, the
 * time-axis strip, each doubled for the crosshair layer), so one canvas's
 * width is not the chart's. The box that encloses every canvas is what "the
 * chart fills its panel" means.
 */
async function chartFit(page: Page): Promise<ChartFit> {
  return page.evaluate(() => {
    const container = document.querySelector('[data-testid="market-chart"]') as HTMLElement;
    const canvases = Array.from(container.querySelectorAll("canvas"));
    const rect = container.getBoundingClientRect();
    let right = 0;
    let bottom = 0;
    for (const canvas of canvases) {
      const canvasRect = canvas.getBoundingClientRect();
      right = Math.max(right, canvasRect.right - rect.left);
      bottom = Math.max(bottom, canvasRect.bottom - rect.top);
    }
    return {
      containerWidth: rect.width,
      containerHeight: rect.height,
      filledWidth: right,
      filledHeight: bottom,
    };
  });
}

/** Waits for the chart to settle, then asserts its canvases fill the container within a few pixels: never short of it, never past it. */
export async function expectChartFillsContainer(page: Page): Promise<ChartFit> {
  await settleFrames(page);
  const fit = await chartFit(page);
  expect(Math.abs(fit.filledWidth - fit.containerWidth)).toBeLessThanOrEqual(TOLERANCE_PX);
  expect(Math.abs(fit.filledHeight - fit.containerHeight)).toBeLessThanOrEqual(TOLERANCE_PX);
  return fit;
}
