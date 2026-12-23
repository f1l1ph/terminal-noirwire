"use client";

import {
  AreaSeries,
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  LineStyle,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LineData,
  type LineWidth,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { formatDecimal } from "@/lib/format";
import { shownPriceDecimals } from "@/lib/market-data/precision";
import {
  changePercent,
  HISTORY_RANGES,
  RANGE_SPECS,
  rangeStartPrice,
  referenceLabel,
  type HistoryRange,
  type ReferenceCandle,
} from "@/lib/market-data/reference-history";
import { useReferenceHistory } from "@/lib/market-data/useReferenceHistory";
import type { Candle, MarketInfo, PublicFill } from "@/lib/market-data/types";
import { observeResizeNextFrame } from "@/lib/resizeFrame";
import type { LimitLine } from "@/lib/trading/limitLine";
import { tripwireLine } from "@/lib/trading/tripwire";
import { useTripwireMood } from "@/components/TripwireContext";
import { TripwirePrimitive } from "@/components/tripwirePrimitive";

const UP = "#75bc97";
const DOWN = "#f18d80";
const MARK_LINE = "#e8e6e1";
const MARK_LINE_STALE = "#b08a3a";

type ChartMode = "area" | "candles";

function toUtcSeconds(epochMs: number): UTCTimestamp {
  return Math.floor(epochMs / 1000) as UTCTimestamp;
}

function formatChartTime(seconds: number, range: HistoryRange): string {
  const date = new Date(seconds * 1000);
  if (range === "1H" || range === "1D") {
    return date.toLocaleString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function fromVenueCandle(candle: Candle): ReferenceCandle {
  return {
    time: toUtcSeconds(candle.startMs),
    open: Number(candle.open),
    high: Number(candle.high),
    low: Number(candle.low),
    close: Number(candle.close),
  };
}

interface Readout {
  price: number;
  time: number;
}

interface ChartParts {
  chart: IChartApi;
  area: ISeriesApi<"Area">;
  candles: ISeriesApi<"Candlestick">;
  tripwires: TripwirePrimitive[];
  markers: ISeriesMarkersPluginApi<Time>[];
  removed: boolean;
}

interface PriceLine {
  price: number;
  color: string;
  lineWidth: LineWidth;
  dashed: boolean;
  title?: string;
}

/**
 * Draws `line` on both series while it is set. A removed chart took its lines
 * with it, and removing one from it afterwards would schedule a paint on a
 * disposed canvas, so a line is only removed while its chart is still live.
 */
function usePriceLine(
  partsRef: RefObject<ChartParts | null>,
  line: PriceLine | null,
  marketId: string | undefined,
): void {
  const price = line?.price;
  const color = line?.color;
  const lineWidth = line?.lineWidth;
  const dashed = line?.dashed;
  const title = line?.title ?? "";
  useEffect(() => {
    const parts = partsRef.current;
    if (!parts || price === undefined || color === undefined || lineWidth === undefined) return;
    const options = {
      price,
      color,
      lineWidth,
      lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid,
      axisLabelVisible: true,
      title,
    };
    const areaLine = parts.area.createPriceLine(options);
    const candleLine = parts.candles.createPriceLine(options);
    return () => {
      if (parts.removed) return;
      parts.area.removePriceLine(areaLine);
      parts.candles.removePriceLine(candleLine);
    };
  }, [partsRef, price, color, lineWidth, dashed, title, marketId]);
}

export function MarketChart({
  market,
  candles,
  mark,
  publicFills,
  ownSequences,
  loading,
  markStale = false,
  limitLine = null,
}: {
  /** The order form's draft limit price: drawn as a dashed line in the side's colour, with its price on the axis. */
  limitLine?: LimitLine | null;
  market: MarketInfo | undefined;
  /** The venue's own candles: drawn when the market has no reference history or it is unavailable, and they hold at least two. */
  candles: Candle[];
  /** The one current price. The chart ends at it and draws a dashed line there. */
  mark: { price: string; time: number } | null;
  publicFills: PublicFill[];
  /** This trader's own fills' sequence numbers (mode-agnostic; see PublicTape.tsx). */
  ownSequences: ReadonlySet<number>;
  loading: boolean;
  /** Past the freshness window: the dashed mark line turns amber. */
  markStale?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const partsRef = useRef<ChartParts | null>(null);
  const tripwireMood = useTripwireMood();
  const priceDecimals = market ? shownPriceDecimals(market) : 2;
  const priceDecimalsRef = useRef(priceDecimals);
  const [range, setRange] = useState<HistoryRange>("1D");
  const [mode, setMode] = useState<ChartMode>("area");
  const [readout, setReadout] = useState<Readout | null>(null);
  const reference = useReferenceHistory(range, market?.id);

  useEffect(() => {
    priceDecimalsRef.current = priceDecimals;
  }, [priceDecimals]);

  const venueCandles = useMemo(
    () =>
      candles
        .map(fromVenueCandle)
        .filter((candle) => Object.values(candle).every(Number.isFinite))
        .sort((a, b) => a.time - b.time),
    [candles],
  );
  const usingReference = reference.candles.length >= 2;
  const series = useMemo<ReferenceCandle[]>(
    () => (usingReference ? reference.candles : venueCandles.length >= 2 ? venueCandles : []),
    [usingReference, reference.candles, venueCandles],
  );
  const hasSeries = series.length > 0;
  const markValue = mark ? Number(mark.price) : NaN;
  const hasMark = Number.isFinite(markValue);

  const lastClose = series.at(-1)?.close ?? null;
  const endPrice = hasMark ? markValue : lastClose;
  const rangeChange = endPrice === null ? null : changePercent(rangeStartPrice(series), endPrice);
  const trendColor = rangeChange !== null && rangeChange < 0 ? DOWN : UP;

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const priceFormat = {
      type: "price" as const,
      precision: priceDecimalsRef.current,
      minMove: 1 / 10 ** priceDecimalsRef.current,
    };
    const chart = createChart(container, {
      width: container.clientWidth,
      height: container.clientHeight,
      layout: {
        background: { color: "transparent" },
        textColor: "#8d8b86",
        fontFamily: "var(--font-sans)",
        fontSize: 11,
        attributionLogo: true,
      },
      grid: { horzLines: { color: "#1f2124" }, vertLines: { visible: false } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.2, bottom: 0.1 } },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 2,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
      crosshair: {
        vertLine: {
          color: "#515458",
          style: LineStyle.Dashed,
          width: 1,
          labelVisible: false,
        },
        horzLine: { visible: false, labelVisible: false },
      },
      handleScroll: false,
      handleScale: false,
    });
    const area = chart.addSeries(AreaSeries, {
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerRadius: 4,
      priceFormat,
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
      priceLineVisible: false,
      lastValueVisible: false,
      visible: false,
      priceFormat,
    });

    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (param.time === undefined) {
        setReadout(null);
        return;
      }
      const areaValue = param.seriesData.get(area) as LineData | undefined;
      const candleValue = param.seriesData.get(candleSeries) as CandlestickData | undefined;
      const price = areaValue?.value ?? candleValue?.close;
      setReadout(price === undefined ? null : { price, time: Number(param.time) });
    });

    const tripwires = [new TripwirePrimitive(), new TripwirePrimitive()];
    area.attachPrimitive(tripwires[0]);
    candleSeries.attachPrimitive(tripwires[1]);

    const parts: ChartParts = {
      chart,
      area,
      candles: candleSeries,
      tripwires,
      markers: [createSeriesMarkers(area), createSeriesMarkers(candleSeries)],
      removed: false,
    };
    partsRef.current = parts;

    const stopResizing = observeResizeNextFrame([container], (entries) => {
      const entry = entries[0];
      if (!entry) return;
      chart.resize(entry.contentRect.width, entry.contentRect.height);
    });

    return () => {
      stopResizing();
      parts.removed = true;
      partsRef.current = null;
      chart.remove();
    };
  }, [market?.id]);

  useEffect(() => {
    const parts = partsRef.current;
    if (!parts) return;
    parts.area.applyOptions({
      visible: mode === "area",
      lineColor: trendColor,
      topColor: `${trendColor}40`,
      bottomColor: `${trendColor}00`,
    });
    parts.candles.applyOptions({ visible: mode === "candles" });
  }, [mode, trendColor, market?.id]);

  useEffect(() => {
    const parts = partsRef.current;
    if (!parts) return;
    const lastTime = series.at(-1)?.time ?? 0;
    const markTime = toUtcSeconds(mark?.time ?? 0);
    const areaPoints = series.map((candle) => ({
      time: candle.time as UTCTimestamp,
      value: candle.close,
    }));
    if (hasMark && markTime > lastTime && areaPoints.length > 0) {
      areaPoints.push({ time: markTime, value: markValue });
    }
    try {
      parts.area.setData(areaPoints);
      parts.candles.setData(
        series.map((candle) => ({
          time: candle.time as UTCTimestamp,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        })),
      );
      if (areaPoints.length > 0) parts.chart.timeScale().fitContent();
    } catch {
      // Out-of-order or malformed points are dropped rather than throwing.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, mark, market?.id]);

  usePriceLine(
    partsRef,
    hasSeries && hasMark
      ? {
          price: markValue,
          color: markStale ? MARK_LINE_STALE : MARK_LINE,
          lineWidth: 1,
          dashed: true,
        }
      : null,
    market?.id,
  );

  usePriceLine(
    partsRef,
    hasSeries && limitLine
      ? {
          price: limitLine.price,
          color: limitLine.side === "sell" ? DOWN : UP,
          lineWidth: 1,
          dashed: true,
        }
      : null,
    market?.id,
  );

  const wire = tripwireLine(tripwireMood, market?.id);
  usePriceLine(partsRef, hasSeries ? wire : null, market?.id);

  const wirePrice = wire?.price ?? null;
  const wireColor = wire?.color ?? null;
  const wireIntensity = tripwireMood?.intensity ?? 0;
  useEffect(() => {
    const shade =
      wirePrice !== null && wireColor !== null && hasMark
        ? {
            markPrice: markValue,
            targetPrice: wirePrice,
            color: wireColor,
            intensity: wireIntensity,
          }
        : null;
    for (const primitive of partsRef.current?.tripwires ?? []) primitive.setShade(shade);
  }, [wirePrice, wireColor, wireIntensity, markValue, hasMark, market?.id]);

  const ownMarkers = useMemo(() => {
    const first = series[0]?.time;
    const last = series.at(-1)?.time;
    if (first === undefined || last === undefined) return [];
    const bucketMs = RANGE_SPECS[range].granularitySec * 1000;
    const byBucket = new Map<number, number>();
    for (const fill of publicFills) {
      if (!ownSequences.has(fill.sequence)) continue;
      const bucket = Math.floor(fill.timestampMs / bucketMs) * bucketMs;
      byBucket.set(bucket, (byBucket.get(bucket) ?? 0) + 1);
    }
    const markers: SeriesMarker<Time>[] = [];
    for (const [bucket, count] of [...byBucket.entries()].sort(([a], [b]) => a - b)) {
      const time = toUtcSeconds(bucket);
      if (time < first || time > last) continue;
      markers.push({
        time,
        position: "aboveBar",
        color: "#f5f3ee",
        shape: "circle",
        text: count > 1 ? `×${count}` : undefined,
      });
    }
    return markers;
  }, [series, publicFills, ownSequences, range]);

  useEffect(() => {
    try {
      for (const markers of partsRef.current?.markers ?? []) markers.setMarkers(ownMarkers);
    } catch {
      // Markers are decorative; a malformed set is dropped rather than throwing.
    }
  }, [ownMarkers, market?.id]);

  const noSeries = !hasSeries;
  const waiting = noSeries && (reference.status === "loading" || loading);

  const caption =
    usingReference && reference.product !== null
      ? referenceLabel(reference.product)
      : noSeries
        ? "History unavailable"
        : reference.status === "none"
          ? "Venue price history"
          : "Venue price history. Reference history unavailable";

  const toggle = (active: boolean) =>
    `rounded-tile min-h-8 px-2.5 text-[12px] ${
      active ? "bg-elevated text-ink-strong" : "text-dim hover:bg-surface-raised"
    }`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pb-1 sm:flex-nowrap">
        <div className="flex gap-1" role="group" aria-label="Chart period">
          {HISTORY_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={range === option}
              onClick={() => setRange(option)}
              className={toggle(range === option)}
            >
              {option}
            </button>
          ))}
        </div>
        <span
          className="text-faint order-last min-w-0 basis-full pl-1 text-[11px] sm:order-none sm:basis-auto sm:truncate"
          title={caption}
        >
          {caption}
        </span>
        <div className="ml-auto flex shrink-0 gap-1" role="group" aria-label="Chart style">
          <button
            type="button"
            aria-pressed={mode === "area"}
            onClick={() => setMode("area")}
            className={toggle(mode === "area")}
          >
            Line
          </button>
          <button
            type="button"
            aria-pressed={mode === "candles"}
            onClick={() => setMode("candles")}
            className={toggle(mode === "candles")}
          >
            Candles
          </button>
        </div>
      </div>
      <div className="relative min-h-0 min-w-0 flex-1">
        <div ref={containerRef} className="h-full w-full" data-testid="market-chart" />
        {readout && !noSeries && (
          <div
            className="tnum bg-surface/80 rounded-tile pointer-events-none absolute top-1 left-1 z-10 flex items-center gap-2 px-2 py-0.5 text-[12px]"
            aria-live="off"
          >
            <span className="text-ink-strong">${formatDecimal(readout.price, priceDecimals)}</span>
            <span className="text-faint">{formatChartTime(readout.time, range)}</span>
          </div>
        )}
        {noSeries && (
          <div
            role="status"
            className="text-dim absolute inset-0 flex flex-col items-center justify-center gap-1 text-[13px]"
          >
            <p className="text-ink">{waiting ? "Loading price history" : "History unavailable"}</p>
            {!waiting && hasMark && (
              <p className="text-faint text-[12px]">
                Current price ${formatDecimal(markValue, priceDecimals)}
              </p>
            )}
          </div>
        )}
      </div>
      {ownMarkers.length > 0 && (
        <div className="text-faint flex items-center justify-end gap-1.5 px-1 pt-1 text-[11px]">
          <span
            className="inline-flex h-2 w-2 rounded-full"
            style={{ backgroundColor: "#f5f3ee" }}
          />
          your fills
        </div>
      )}
    </div>
  );
}
