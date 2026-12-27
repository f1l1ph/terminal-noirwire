import { ceilToTick, floorToTick, fromFixedPoint, parseFixed } from "./decimal";
import {
  describeExitError,
  exitOutcome,
  maxLossOnStop,
  resolveExit,
  validateExits,
  type ExitError,
  type ExitInput,
  type ExitsNotice,
  type MaxLoss,
} from "./ticketExits";
import { ASSUMED_TAKER_FEE_BPS } from "./risk";
import { plainNumber, TRIGGER_NAME, withoutNothingChanged } from "./triggers";
import type { TriggerKind } from "./types";

/** The most exits one position can carry, take profits and stop losses together. */
export const MAX_EXITS_PER_POSITION = 8;

/** How many exits of each kind the exchange accepts; the first of each kind is guaranteed room. */
export interface ExitCapability {
  takeProfits: number;
  stopLosses: number;
}

export const DEFAULT_EXIT_CAPABILITY: ExitCapability = { takeProfits: 1, stopLosses: 1 };

/** Whether the ticket has anything to offer beyond one take profit and one stop loss. */
export function allowsExitList(capability: ExitCapability): boolean {
  return capability.takeProfits > 1 || capability.stopLosses > 1;
}

function limitFor(capability: ExitCapability, kind: TriggerKind): number {
  return kind === "takeProfit" ? capability.takeProfits : capability.stopLosses;
}

/**
 * What one exit closes when it fires: all of what its order opens, or a fixed
 * amount of that. An exit sent with an order is bound to the order and never
 * covers more of the position than the order opened.
 */
export type ExitRowSize = { mode: "whole" } | { mode: "amount"; text: string };

export interface ExitRow {
  id: string;
  kind: TriggerKind;
  /** What the trader entered for the trigger price; null: nothing yet. */
  input: ExitInput | null;
  size: ExitRowSize;
}

export function canAddExit(
  rows: readonly ExitRow[],
  kind: TriggerKind,
  capability: ExitCapability,
): boolean {
  const ofKind = rows.filter((row) => row.kind === kind).length;
  return rows.length < MAX_EXITS_PER_POSITION && ofKind < limitFor(capability, kind);
}

/** The rows with an empty one of `kind` added, or the same rows when the limit is reached. */
export function addExitRow(
  rows: readonly ExitRow[],
  kind: TriggerKind,
  capability: ExitCapability,
  id: string,
): ExitRow[] {
  if (!canAddExit(rows, kind, capability)) return [...rows];
  return [...rows, { id, kind, input: null, size: { mode: "whole" } }];
}

export interface ExitRowView {
  id: string;
  kind: TriggerKind;
  /** "Take profit 2": the row's place among the rows of its kind. */
  name: string;
  priceText: string;
  percentText: string;
  /** The price that will be set; null while it is empty or refused. */
  price: string | null;
  /** Why the row is refused, in plain words. */
  message: string | null;
  /** "Closes 33% at 160.00" */
  summary: string | null;
  /** The profit or loss when it closes what it closes, a fixed-point amount in the quote token. */
  outcome: bigint | null;
  /** The first take profit and the first stop loss are always accepted; the others only when there is room. */
  guaranteed: boolean;
}

/** One exit ready to send: its price, and the amount it closes (null: all of what the order opens). */
export interface SendableExit {
  id: string;
  kind: TriggerKind;
  price: string;
  size: string | null;
}

export interface ExitListView {
  rows: ExitRowView[];
  sendable: SendableExit[];
  /** The profit if every take profit fills in order; null without one. */
  totalProfit: bigint | null;
  /** The loss at the nearest stop's worst price; null without a stop loss. */
  maxLoss: MaxLoss | null;
  hasError: boolean;
}

interface Checked {
  row: ExitRow;
  name: string;
  priceText: string;
  percentText: string;
  price: string | null;
  size: bigint | null;
  message: string | null;
  guaranteed: boolean;
}

const CLOSES_NOTHING =
  "This take profit closes nothing: earlier take profits already close all of this order. Remove it or lower their amounts.";

function kindName(kind: TriggerKind): string {
  return TRIGGER_NAME[kind].toLowerCase();
}

function amountError(
  text: string,
  lot: string,
  orderSize: bigint | null,
): { error: string } | { amount: bigint } {
  const amount = parseFixed(text.trim());
  if (amount === null || amount <= 0n) return { error: "Enter an amount above zero." };
  const lotValue = parseFixed(lot);
  if (lotValue !== null && lotValue > 0n && amount % lotValue !== 0n) {
    return { error: `Use increments of ${plainNumber(lot)}.` };
  }
  if (orderSize !== null && amount > orderSize) return { error: "That is more than this order." };
  return { amount };
}

/** Everything the ticket's list of exits shows, worked out from the rows and the order as it stands. */
export function ticketExitListView(params: {
  rows: readonly ExitRow[];
  long: boolean;
  entry: string | null;
  size: string;
  tick: string;
  lot: string;
  priceDecimals: number;
  takerFeeBps?: number;
  capability: ExitCapability;
}): ExitListView {
  const { rows, long, entry, tick, lot, priceDecimals, capability } = params;
  const takerFeeBps = params.takerFeeBps ?? ASSUMED_TAKER_FEE_BPS;
  const parsedSize = parseFixed(params.size);
  const orderSize = parsedSize !== null && parsedSize > 0n ? parsedSize : null;
  const seen: Record<TriggerKind, number> = { takeProfit: 0, stopLoss: 0 };
  const pricesSeen: Record<TriggerKind, bigint[]> = { takeProfit: [], stopLoss: [] };

  const checked: Checked[] = rows.map((row, index) => {
    const { kind, input } = row;
    const placeInKind = seen[kind]++;
    const { price, percent } = resolveExit({ kind, long, entry, tick, priceDecimals, input });
    const text = input?.text.trim() ?? "";
    let priceError: ExitError | null =
      validateExits({
        long,
        entry,
        tick,
        prices: {
          takeProfit: kind === "takeProfit" ? price : null,
          stopLoss: kind === "stopLoss" ? price : null,
        },
      })[kind] ?? null;
    if (text && price === null) priceError = entry === null ? "entryUnavailable" : "percentInvalid";
    let message = priceError === null ? null : describeExitError(priceError, kind, long, tick);

    let size: bigint | null = orderSize;
    if (row.size.mode === "amount") {
      const result = amountError(row.size.text, lot, orderSize);
      if ("error" in result) {
        size = null;
        if (message === null && text) message = result.error;
      } else {
        size = result.amount;
      }
    }

    const valid = text !== "" && message === null && price !== null ? price : null;
    const priceValue = valid === null ? null : parseFixed(valid);
    if (message === null && text) {
      if (index >= MAX_EXITS_PER_POSITION) {
        message = `A position can have at most ${MAX_EXITS_PER_POSITION} exits.`;
      } else if (placeInKind >= limitFor(capability, kind)) {
        const limit = limitFor(capability, kind);
        message = `You can set ${limit} ${kindName(kind)}${limit === 1 ? "" : "s"} on a position.`;
      } else if (priceValue !== null && pricesSeen[kind].includes(priceValue)) {
        message = `This is the same price as another ${kindName(kind)}. Remove one or change the price.`;
      }
    }
    if (message === null && priceValue !== null) pricesSeen[kind].push(priceValue);

    return {
      row,
      name: `${TRIGGER_NAME[kind]} ${placeInKind + 1}`,
      priceText: input?.source === "price" ? input.text : (price ?? ""),
      percentText: input?.source === "percent" ? input.text : (percent ?? ""),
      price: message === null ? valid : null,
      size,
      message,
      guaranteed: placeInKind === 0,
    };
  });

  const closes = closingSizes(checked, long, orderSize);
  // The exchange refuses the whole order when its take profits add up to more
  // than it opens, so one that would close nothing is an error here.
  for (const item of checked) {
    if (item.row.kind !== "takeProfit" || item.price === null) continue;
    if ((closes.get(item.row.id) ?? 1n) > 0n) continue;
    item.message = CLOSES_NOTHING;
    item.price = null;
  }
  const outcomeFor = (item: Checked, closing: bigint | null): bigint | null =>
    item.price === null || closing === null || closing <= 0n || entry === null
      ? null
      : exitOutcome({
          long,
          entry,
          price: item.price,
          size: fromFixedPoint(closing, 9),
          takerFeeBps,
        });

  const views: ExitRowView[] = checked.map((item) => {
    const closing = closes.get(item.row.id) ?? null;
    return {
      id: item.row.id,
      kind: item.row.kind,
      name: item.name,
      priceText: item.priceText,
      percentText: item.percentText,
      price: item.price,
      message: item.message,
      summary: summaryFor(item, closing, orderSize, priceDecimals),
      outcome: outcomeFor(item, closing),
      guaranteed: item.guaranteed,
    };
  });

  const profits = views.filter((view) => view.kind === "takeProfit" && view.outcome !== null);
  const totalProfit =
    profits.length === 0 ? null : profits.reduce((sum, view) => sum + (view.outcome ?? 0n), 0n);

  return {
    rows: views,
    sendable: checked.flatMap((item) => {
      if (item.price === null || item.row.input === null) return [];
      const closing = closes.get(item.row.id) ?? null;
      const size = sentSize(item, closing, orderSize);
      return [{ id: item.row.id, kind: item.row.kind, price: item.price, size }];
    }),
    totalProfit,
    maxLoss: nearestStopLoss(checked, closes, { long, entry, takerFeeBps, tick, priceDecimals }),
    hasError: views.some((view) => view.message !== null),
  };
}

/** What each valid exit closes: a take profit works through what is left from the nearest price outwards, a stop loss stands alone. */
function closingSizes(
  checked: readonly Checked[],
  long: boolean,
  orderSize: bigint | null,
): Map<string, bigint> {
  const closes = new Map<string, bigint>();
  if (orderSize === null) return closes;
  const valid = checked.filter((item) => item.price !== null);
  for (const item of valid) {
    if (item.row.kind === "stopLoss") closes.set(item.row.id, closeOf(item, orderSize));
  }
  const ladder = valid
    .filter((item) => item.row.kind === "takeProfit")
    .map((item) => ({ item, price: parseFixed(item.price ?? "") ?? 0n }))
    .sort((a, b) => (long ? Number(a.price - b.price) : Number(b.price - a.price)));
  let left = orderSize;
  for (const { item } of ladder) {
    const closing = closeOf(item, left);
    closes.set(item.row.id, closing);
    left -= closing;
  }
  return closes;
}

/**
 * The amount an exit is sent with: what it closes once the take profits nearer
 * the entry have closed theirs, so the take profits never add up to more than
 * the order. Null when that is all of the order.
 */
function sentSize(item: Checked, closing: bigint | null, orderSize: bigint | null): string | null {
  const amount = closing ?? (item.row.size.mode === "whole" ? null : item.size);
  if (amount === null || (orderSize !== null && amount >= orderSize)) return null;
  return plainNumber(fromFixedPoint(amount, 9));
}

function closeOf(item: Checked, available: bigint): bigint {
  if (item.row.size.mode === "whole" || item.size === null) return available;
  return item.size < available ? item.size : available;
}

function summaryFor(
  item: Checked,
  closing: bigint | null,
  orderSize: bigint | null,
  priceDecimals: number,
): string | null {
  const price = item.price === null ? null : parseFixed(item.price);
  if (price === null || closing === null || orderSize === null || closing <= 0n) return null;
  const at = fromFixedPoint(price, priceDecimals);
  if (closing >= orderSize) return `Closes all of this order at ${at}`;
  return `Closes ${shareOf(closing, orderSize)} of this order at ${at}`;
}

/** A share as a percent, cut down to one decimal when it is not whole so shares never add up to more than 100%. */
function shareOf(part: bigint, whole: bigint): string {
  const tenths = (part * 1000n) / whole;
  return tenths % 10n === 0n ? `${tenths / 10n}%` : `${tenths / 10n}.${tenths % 10n}%`;
}

function nearestStopLoss(
  checked: readonly Checked[],
  closes: Map<string, bigint>,
  context: {
    long: boolean;
    entry: string | null;
    takerFeeBps: number;
    tick: string;
    priceDecimals: number;
  },
): MaxLoss | null {
  const { long, entry } = context;
  if (entry === null) return null;
  const stops = checked
    .filter((item) => item.row.kind === "stopLoss" && item.price !== null)
    .map((item) => ({ item, price: parseFixed(item.price ?? "") ?? 0n }))
    .sort((a, b) => (long ? Number(b.price - a.price) : Number(a.price - b.price)));
  const nearest = stops[0];
  const closing = nearest ? closes.get(nearest.item.row.id) : undefined;
  if (!nearest || nearest.item.price === null || closing === undefined || closing <= 0n)
    return null;
  const amount = maxLossOnStop({
    long,
    entry,
    stop: nearest.item.price,
    size: fromFixedPoint(closing, 9),
    takerFeeBps: context.takerFeeBps,
    tick: context.tick,
    priceDecimals: context.priceDecimals,
  });
  return amount === null ? null : { basis: "stop", amount };
}

/** The most steps a take profit ladder can have beside the stop losses already in the rows. */
export function ladderRoom(rows: readonly ExitRow[], capability: ExitCapability): number {
  const stops = rows.filter((row) => row.kind === "stopLoss").length;
  return Math.max(0, Math.min(capability.takeProfits, MAX_EXITS_PER_POSITION - stops));
}

/**
 * Take profits spread evenly from one price to another, each closing an equal
 * share of `size` on the lot (the last takes what is left). Each price is
 * rounded onto the tick the way a single take profit is: further from the
 * entry, never nearer. Null when the inputs make no ladder.
 */
export function ladderRows(params: {
  from: string;
  to: string;
  steps: number;
  size: string;
  lot: string;
  long: boolean;
  tick: string;
  priceDecimals: number;
  idFor: (index: number) => string;
}): ExitRow[] | null {
  const { steps, long } = params;
  const from = parseFixed(params.from);
  const to = parseFixed(params.to);
  const size = parseFixed(params.size);
  const tick = parseFixed(params.tick) ?? 0n;
  const lot = parseFixed(params.lot) ?? 0n;
  if (!Number.isInteger(steps) || steps < 2 || steps > MAX_EXITS_PER_POSITION) return null;
  if (from === null || to === null || from <= 0n || to <= 0n || from === to) return null;
  if (size === null || size <= 0n) return null;
  const share = floorToTick(size / BigInt(steps), lot);
  if (share <= 0n) return null;
  const last = size - share * BigInt(steps - 1);
  const rows: ExitRow[] = [];
  for (let index = 0; index < steps; index++) {
    const exact = from + ((to - from) * BigInt(index)) / BigInt(steps - 1);
    const price = long ? ceilToTick(exact, tick) : floorToTick(exact, tick);
    rows.push({
      id: params.idFor(index),
      kind: "takeProfit",
      input: { source: "price", text: fromFixedPoint(price, params.priceDecimals) },
      size: {
        mode: "amount",
        text: plainNumber(fromFixedPoint(index === steps - 1 ? last : share, 9)),
      },
    });
  }
  return rows;
}

export interface SplitExits<T> {
  /** Sent with the order, so they cover what it fills. */
  travels: T[];
  /** Sent after the order, once it has filled. */
  follows: T[];
}

/**
 * Which exits go with the order, given how many it can carry: the guaranteed
 * ones first (the first take profit, then the first stop loss), then the
 * rest in the order they are listed.
 */
export function splitExitRows<T extends { kind: TriggerKind }>(
  rows: readonly T[],
  carry: number,
): SplitExits<T> {
  const firstOf = (kind: TriggerKind) => rows.find((row) => row.kind === kind);
  const guaranteed = [firstOf("takeProfit"), firstOf("stopLoss")].filter(
    (row): row is T => row !== undefined,
  );
  const ordered = [...guaranteed, ...rows.filter((row) => !guaranteed.includes(row))];
  const count = Math.max(0, Math.floor(carry));
  return { travels: ordered.slice(0, count), follows: ordered.slice(count) };
}

/** How the order the exits belong to ended up. */
export type ExitOrderState = "filled" | "partial" | "resting" | "notFilled";

export type ExitRowOutcome =
  | { kind: "set" }
  | { kind: "refused"; reason: string }
  | { kind: "notSent"; order: Exclude<ExitOrderState, "filled"> };

export interface ExitRowReport {
  name: string;
  price: string;
  outcome: ExitRowOutcome;
}

/**
 * What came of each exit. After a full fill every exit is set or refused for
 * its own reason. After a partial fill only those that travelled with the
 * order apply; while the order rests, or when it did not fill, none do.
 */
export function exitRowReports(params: {
  split: SplitExits<{ id: string; kind: TriggerKind; price: string }>;
  order: ExitOrderState;
  refusals: Record<string, string>;
}): ExitRowReport[] {
  const { split, order, refusals } = params;
  const seen: Record<TriggerKind, number> = { takeProfit: 0, stopLoss: 0 };
  const named =
    (travelled: boolean) => (row: { id: string; kind: TriggerKind; price: string }) => ({
      row,
      travelled,
      name: `${TRIGGER_NAME[row.kind]} ${++seen[row.kind]}`,
    });
  const items = [...split.travels.map(named(true)), ...split.follows.map(named(false))];
  return items.map(({ row, travelled, name }) => {
    if (order !== "filled" && !(order === "partial" && travelled)) {
      return { name, price: row.price, outcome: { kind: "notSent", order } };
    }
    const refusal = refusals[row.id];
    const outcome: ExitRowOutcome =
      refusal === undefined ? { kind: "set" } : { kind: "refused", reason: refusal };
    return { name, price: row.price, outcome };
  });
}

const NOT_SENT_BECAUSE: Record<Exclude<ExitOrderState, "filled">, string> = {
  partial:
    "Your order filled only in part, so only the exits sent with it apply. Set it on the position.",
  resting: "Your order has not filled yet. Set it on the position once it fills.",
  notFilled: "Your order did not fill.",
};

function endWithStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** One plain sentence for each exit. */
export function exitRowLines(reports: readonly ExitRowReport[]): string[] {
  return reports.map(({ name, price, outcome }) => {
    switch (outcome.kind) {
      case "set":
        return `${name} set at ${price}.`;
      case "refused":
        return `${name} at ${price} was not set: ${endWithStop(withoutNothingChanged(outcome.reason))} Your order and your other exits are not affected.`;
      case "notSent":
        return `${name} at ${price} was not sent: ${NOT_SENT_BECAUSE[outcome.order]}`;
    }
  });
}

/** The notice the positions area shows for a list of exits. */
export function exitListNotice(reports: readonly ExitRowReport[]): ExitsNotice {
  return { lines: exitRowLines(reports), failure: null };
}
