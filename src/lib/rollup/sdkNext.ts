/**
 * The next exchange layout's half of the `@noirwire/orderbook` boundary; sdk.ts
 * holds the current layout's. Only these two files import the package, so the
 * rest of the terminal sees the plain shapes defined or re-exported here.
 */
import "../bufferBigInt";
import { ComputeBudgetProgram, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  ATTACHED_EXITS,
  BUCKETS,
  EXCHANGE_LAYOUT,
  EXCHANGE_LAYOUT_NEXT,
  EXIT_KIND,
  EXIT_LIMIT,
  EXIT_VIEW_FLAG,
  EXIT_VIEW_STATE,
  EXIT_WHOLE,
  ISOLATED_MARGIN,
  Instructions,
  InstructionsV4,
  LAUNCH_MARKETS,
  LAYOUT_ERROR,
  LAYOUT_FROZEN,
  MAX_COMPUTE_UNITS,
  MAX_ROLLUP_TRANSACTION_BYTES,
  MarginInstructionsV4,
  POOL_PAGE_NUMBERS,
  PROFIT_WAIT,
  RESULT_MARGIN_MODE,
  RESULT_MOVE_ISOLATED,
  RISK_ROWS_PER_PAGE,
  SESSION,
  SESSIONS,
  TRIGGER_KIND,
  TRIGGER_RESULT_KIND,
  VIEW_SEAT_AT,
  decodeMarketExt,
  decodeRiskPage,
  decodeRoot4,
  decodeView,
  exitHandleOf,
  isIsolated,
  isolatedMaskAt,
  lossSettingsOf,
  marketExtAddress,
  marketsWithExt,
  transactionBytes,
  viewBucketCash,
  viewOverflow,
  AddressesV4,
  type AssetKind,
  type CustodyToken,
  type ExitLine,
  type ExitSpec,
  type MarketExt,
  type OrderInput,
  type OrderKeyCall,
  type OrderResult,
  type RiskRow,
  type Root4,
  type TriggerParams,
  type View,
} from "@noirwire/orderbook";

export type { ExitLine, ExitSpec, MarketExt, RiskRow };

/** The exchange account's layout words: the layout trading runs on now, the one it moves to, and the frozen word it holds while it moves. */
export const LAYOUT_WORD = {
  current: EXCHANGE_LAYOUT,
  next: EXCHANGE_LAYOUT_NEXT,
  moving: LAYOUT_FROZEN,
} as const;

/** A failed transaction's code when its call is one the layout the exchange now runs has closed. */
export const LAYOUT_ALREADY_ACTIVE_CODE = LAYOUT_ERROR.layoutAlreadyActive;

/** The root record's feature switches the terminal reads. */
export const NEXT_GATE = {
  attachedExits: ATTACHED_EXITS,
  isolatedMargin: ISOLATED_MARGIN,
  sessions: SESSIONS,
  profitWait: PROFIT_WAIT,
} as const;

export const gateOpen = (gates: number, bit: number): boolean => (gates & bit) !== 0;

/** The most exits one position holds, and so the most one order can carry. */
export const NEXT_EXIT_LIMIT = EXIT_LIMIT;
export const NEXT_SESSION = SESSION;
export const NEXT_RESULT_KIND = {
  setTrigger: TRIGGER_RESULT_KIND.setTrigger,
  marginMode: RESULT_MARGIN_MODE,
  moveIsolated: RESULT_MOVE_ISOLATED,
} as const;

/** What the root record states for a trader's calls. */
export interface NextRoot {
  /** The feature switches (`NEXT_GATE`). */
  gates: number;
  pages: NextPages;
  /** How long profit above a seat's principal waits after the last market settles. */
  profitWaitSeconds: number;
}

/** The root record's switches, pages and profit wait, from its raw bytes. */
export function nextRootOf(rootData: Uint8Array): NextRoot {
  const root = decodeRoot4(rootData);
  return {
    gates: root.gates,
    pages: nextPagesOf(root, marketsWithExt(rootData)),
    profitWaitSeconds: lossSettingsOf(rootData).profitWait,
  };
}

/** The rows of one risk page, by market id; a missing row is left out. */
export function riskRowsOf(data: Uint8Array): Map<number, RiskRow> {
  const page = decodeRiskPage(data);
  const rows = new Map<number, RiskRow>();
  page.rows.forEach((row, index) => {
    if (row) rows.set(page.page * RISK_ROWS_PER_PAGE + index, row);
  });
  return rows;
}

export function decodeNextMarketExt(data: Uint8Array): MarketExt {
  return decodeMarketExt(data);
}

/** The addresses the next layout reads besides the current layout's. */
export function nextAddresses(programId: PublicKey) {
  const next = new AddressesV4(programId);
  return {
    root: next.root4,
    riskPage: (page: number) => next.riskPage(page),
    marketExt: (marketId: number) => marketExtAddress(programId, marketId),
  };
}

/** The perp market ids a root record's 56-bit mask names, in rising order. */
function perpIdsOf(mask: bigint): number[] {
  const ids: number[] = [];
  for (let id = 0; id < 64; id += 1) if ((mask >> BigInt(id)) & 1n) ids.push(id);
  return ids;
}

/** The risk pages that hold the rows of `perpIds`, each once, in rising order. */
function riskPagesOf(perpIds: readonly number[]): number[] {
  return [...new Set(perpIds.map((id) => Math.floor(id / RISK_ROWS_PER_PAGE)))].sort(
    (a, b) => a - b,
  );
}

/** The pages and switches every next-layout call of a trader names, as the root record states them. */
export interface NextPages {
  /** The pages that hold every perp market's row: what an order on a perp market is valued against. */
  riskPages: number[];
  /** The perp markets, by id. An order on any other market names only its own market's page. */
  perps: readonly number[];
  /** Every pool page once the pool is on; none before. */
  poolPages: number[] | undefined;
  /** The markets with an extension, which a call on them names writable. */
  withExt: readonly number[];
  /** The pool is on, so deposits, credits and withdrawals name the seat's principal, whatever the profit wait says. */
  principal: boolean;
}

export function nextPagesOf(
  root: Pick<Root4, "perpMask" | "homePages">,
  withExt: readonly number[],
): NextPages {
  const perps = perpIdsOf(root.perpMask);
  const poolOn = root.homePages !== 0;
  return {
    riskPages: riskPagesOf(perps),
    perps,
    poolPages: poolOn ? [...POOL_PAGE_NUMBERS] : undefined,
    withExt,
    principal: poolOn,
  };
}

export type ExitKindName = "takeProfit" | "stopLoss";

/** One take profit or stop loss in the program's units: prices in quote atoms per lot, size in lots, zero for the whole position. */
export interface NextExit {
  kind: ExitKindName;
  trigger: bigint;
  worst: bigint;
  size: bigint;
  secret: Uint8Array;
}

/** An exit set on the position itself, as a set or a replace names it. */
export function exitSpecOf(exit: NextExit): ExitSpec {
  return {
    kind: EXIT_KIND[exit.kind],
    flags: exit.size === 0n ? EXIT_WHOLE : 0,
    ...(exit.size === 0n ? {} : { size: Number(exit.size) }),
    trigger: exit.trigger,
    worst: exit.worst,
    secret: exit.secret,
  };
}

const SHARE_WHOLE_BPS = 10_000n;

const carriesWhole = (exit: NextExit, orderLots: bigint) =>
  exit.size === 0n || orderLots <= 0n || exit.size >= orderLots;

/**
 * An exit as the order that carries it names it: the whole of what the order
 * opens, or a share of it in basis points, since an order's exit has no size
 * of its own. The exchange covers the share rounded down on the lots filled,
 * so the share is rounded up: on an order of up to 10,000 lots that filled in
 * full it covers exactly the lots asked for, and never fewer on a larger one.
 */
export function carriedSpecOf(exit: NextExit, orderLots: bigint): ExitSpec {
  const whole = carriesWhole(exit, orderLots);
  const share = whole ? 0n : (exit.size * SHARE_WHOLE_BPS + orderLots - 1n) / orderLots;
  return {
    kind: EXIT_KIND[exit.kind],
    flags: whole ? EXIT_WHOLE : 0,
    ...(whole ? {} : { shareBps: Number(share) }),
    trigger: exit.trigger,
    worst: exit.worst,
    secret: exit.secret,
  };
}

/**
 * All the exits one order carries, as it names them, or null when its take
 * profits ask for more than the order opens, which the exchange refuses with
 * the order. Each stop loss stands alone. Rounding each take profit's share up
 * can take them a basis point or so past the whole order; the largest one
 * gives that back, so it may cover one lot less than asked.
 */
export function carriedSpecsOf(exits: readonly NextExit[], orderLots: bigint): ExitSpec[] | null {
  const takeProfits = exits.filter((exit) => exit.kind === "takeProfit");
  const askedLots = takeProfits.reduce(
    (sum, exit) => sum + (carriesWhole(exit, orderLots) ? orderLots : exit.size),
    0n,
  );
  if (orderLots > 0n && askedLots > orderLots) return null;
  if (orderLots <= 0n && takeProfits.length > 1) return null;
  const specs = exits.map((exit) => carriedSpecOf(exit, orderLots));
  const shareOf = (spec: ExitSpec) => BigInt(spec.shareBps ?? Number(SHARE_WHOLE_BPS));
  const taken = specs
    .filter((spec) => spec.kind === EXIT_KIND.takeProfit)
    .reduce((sum, spec) => sum + shareOf(spec), 0n);
  const over = taken - SHARE_WHOLE_BPS;
  if (over <= 0n) return specs;
  const largest = specs.reduce(
    (best, spec, index) =>
      spec.kind === EXIT_KIND.takeProfit && (best < 0 || shareOf(spec) > shareOf(specs[best]))
        ? index
        : best,
    -1,
  );
  const trimmed = shareOf(specs[largest]) - over;
  if (trimmed <= 0n) return null;
  specs[largest] = { ...specs[largest], shareBps: Number(trimmed) };
  return specs;
}

/** The compute every call signed with an order key asks for on the next layout, whatever it does: all one transaction may use. */
export const NEXT_COMPUTE_UNITS = MAX_COMPUTE_UNITS;

/** The instruction that asks for `NEXT_COMPUTE_UNITS`, as the package's client puts it before a keyed call. */
export function nextComputeRequest(): TransactionInstruction {
  return ComputeBudgetProgram.setComputeUnitLimit({ units: NEXT_COMPUTE_UNITS });
}

const TRIGGER_KIND_NAME: Record<number, ExitKindName> = {
  [TRIGGER_KIND.takeProfit]: "takeProfit",
  [TRIGGER_KIND.stopLoss]: "stopLoss",
};

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** What every order-key call carries besides its market and the accounts it is valued against. */
const keyFields = (call: OrderKeyCall) => ({
  orderKey: call.orderKey,
  owner: call.owner,
  expiresAt: call.expiresAt,
  replacement: call.replacement,
  clientOrderId: call.clientOrderId,
});
const handleKey = (marketId: number, kind: ExitKindName) => `${marketId}:${kind}`;

/** One live exit of a position as the exchange listed it into the owner's view, in the program's units. */
export interface ListedExitFacts {
  /** What a replace or a cancel names it by. */
  handle: bigint;
  kind: ExitKindName;
  trigger: bigint;
  worst: bigint;
  /** The lots it closes: its fixed size, or for one an order carries what it would close now; null for the whole position. */
  lots: bigint | null;
  /** Carried by an order, covering what that order opens, rather than set on the position itself. */
  fromOrder: boolean;
  /** For one an order carries on part of what it opens: that part of the order's fills, in basis points; null otherwise. */
  orderShareBps: number | null;
  state: "waiting" | "armed" | "retry";
  /** Its last try could not place a close at its size. */
  unfillable: boolean;
  /** Its last try was held back by the seat's resting orders. */
  blocked: boolean;
}

const EXIT_KIND_NAME: Record<number, ExitKindName> = {
  [EXIT_KIND.takeProfit]: "takeProfit",
  [EXIT_KIND.stopLoss]: "stopLoss",
};

const EXIT_STATE_NAME: Record<number, ListedExitFacts["state"]> = {
  [EXIT_VIEW_STATE.waiting]: "waiting",
  [EXIT_VIEW_STATE.armed]: "armed",
  [EXIT_VIEW_STATE.retry]: "retry",
};

const flagged = (line: ExitLine, flag: number) => (line.flags & flag) !== 0;

export function exitFactsOf(line: ExitLine): ListedExitFacts {
  const whole = flagged(line, EXIT_VIEW_FLAG.whole);
  return {
    handle: line.handle,
    kind: EXIT_KIND_NAME[line.kind] ?? "stopLoss",
    trigger: line.trigger,
    worst: line.worst,
    lots: whole ? null : BigInt(line.lots > 0 ? line.lots : line.armed),
    fromOrder: line.parentSeq !== 0n,
    orderShareBps: line.parentSeq !== 0n && line.shareBps > 0 ? line.shareBps : null,
    state: EXIT_STATE_NAME[line.state] ?? "waiting",
    unfillable: flagged(line, EXIT_VIEW_FLAG.unfillable),
    blocked: flagged(line, EXIT_VIEW_FLAG.blocked),
  };
}

/** The handle a set's result carries in `orderSeq`, or null when the result holds none. */
export function exitHandleFrom(result: Pick<OrderResult, "orderSeq">): bigint | null {
  return exitHandleOf(result.orderSeq) === null ? null : result.orderSeq;
}

/**
 * How many of `exits`, taken in the order given, fit beside the order in one
 * rollup transaction, by the package's own size rule; the rest are not sent.
 */
export function exitsThatFit(
  programId: PublicKey,
  pages: NextPages,
  payer: PublicKey,
  order: OrderInput,
  marketId: number,
  exits: readonly NextExit[],
): number {
  const next = new InstructionsV4(programId);
  const call = {
    orderKey: payer,
    owner: payer,
    expiresAt: 0n,
    replacement: payer,
    clientOrderId: 0n,
    marketId,
    riskPages: pages.riskPages,
    poolPages: pages.poolPages,
    withExt: pages.withExt.includes(marketId),
  };
  const specs = carriedSpecsOf(exits.slice(0, EXIT_LIMIT), order.size) ?? [];
  const compute = nextComputeRequest();
  for (let count = specs.length; count > 0; count -= 1) {
    const size = transactionBytes(
      [compute, next.placeOrder(call, order, specs.slice(0, count))],
      payer,
    );
    if (size <= MAX_ROLLUP_TRANSACTION_BYTES) return count;
  }
  return 0;
}

/**
 * The instruction builder a trader's client uses on the next layout: the
 * package's client keeps building, signing and confirming every call, and
 * this makes the `_v4` form of each one, with the pages the root record
 * names. Exits an order carries, and the handles of exits already set, are
 * handed in before the call is sent, keyed by what the call carries.
 */
export class NextLayoutCalls extends Instructions {
  private readonly next: InstructionsV4;
  private readonly margin: MarginInstructionsV4;
  private pages: NextPages;
  private woundDown: number[] = [];
  private readonly carried = new Map<string, ExitSpec[]>();
  private readonly aimed = new Map<string, bigint>();

  constructor(programId: PublicKey, pages: NextPages) {
    super(programId);
    this.next = new InstructionsV4(programId);
    this.margin = new MarginInstructionsV4(programId);
    this.pages = pages;
  }

  /** The pages the root record states now, which every call built from here on names. */
  setPages(pages: NextPages): void {
    this.pages = pages;
  }

  /** The markets being closed that the seat holds, which a withdrawal built from here on names so each is valued at its settlement price. */
  nameWoundDown(marketIds: readonly number[]): void {
    this.woundDown = [...marketIds];
  }

  /** The exits the order of `orderLots` lots with receipt secret `secret` carries, until `release`. */
  carryExits(secret: Uint8Array, exits: readonly NextExit[], orderLots: bigint): void {
    const specs = carriedSpecsOf(exits.slice(0, EXIT_LIMIT), orderLots);
    if (!specs) throw new Error("the take profits close more than the order opens");
    this.carried.set(hex(secret), specs);
  }

  release(secret: Uint8Array): void {
    this.carried.delete(hex(secret));
  }

  /** Names the exit, by the handle its list showed, that the next `cancelTrigger` of `kind` on `marketId` removes, once. */
  aimCancel(marketId: number, kind: ExitKindName, handle: bigint): void {
    this.aimed.set(handleKey(marketId, kind), handle);
  }

  /**
   * The accounts every call on the market signed with an order key names,
   * whatever it does, as the package's client values its exit calls: the
   * pages of the market and of every perp market, the market's extension
   * when it has one, and the pool. An order, a cancel, a sync and an exit
   * call on one market so name the same public accounts.
   */
  private onMarket(call: OrderKeyCall) {
    const perp = this.pages.perps.includes(call.marketId);
    return {
      ...this.pooled(call),
      riskPages: perp ? this.pages.riskPages : riskPagesOf([call.marketId]),
      withExt: this.pages.withExt.includes(call.marketId),
    };
  }

  private pooled(call: OrderKeyCall) {
    return { ...keyFields(call), marketId: call.marketId, poolPages: this.pages.poolPages };
  }

  override placeOrder(call: OrderKeyCall, order: OrderInput): TransactionInstruction {
    const exits = this.carried.get(hex(order.secret)) ?? [];
    return this.next.placeOrder(this.onMarket(call), order, exits.length > 0 ? exits : undefined);
  }

  override cancelOrder(call: OrderKeyCall, orderSeq: bigint): TransactionInstruction {
    return this.next.cancelOrder(this.onMarket(call), orderSeq);
  }

  override cancelAll(call: OrderKeyCall, maxCancels: number): TransactionInstruction {
    return this.next.cancelAll(this.onMarket(call), maxCancels);
  }

  override syncView(call: OrderKeyCall): TransactionInstruction {
    return this.next.syncView(this.onMarket(call));
  }

  override transferBetweenBalances(
    call: OrderKeyCall,
    toCollateral: boolean,
    spotToken: number,
    amount: bigint,
  ): TransactionInstruction {
    return this.next.transferBetweenBalances(
      { ...keyFields(call), poolPages: this.pages.poolPages, riskPages: this.pages.riskPages },
      toCollateral,
      spotToken,
      amount,
    );
  }

  override withdrawByKey(
    orderKey: PublicKey,
    owner: PublicKey,
    replacement: PublicKey,
    expiresAt: bigint,
    to: PublicKey,
    token: CustodyToken,
    asset: AssetKind,
    amount: bigint,
  ): TransactionInstruction {
    return this.next.withdrawByKey(
      orderKey,
      owner,
      replacement,
      expiresAt,
      to,
      token,
      asset,
      amount,
      this.pages.riskPages,
      this.pages.poolPages,
      this.pages.principal,
      this.woundDown,
    );
  }

  override setTrigger(call: OrderKeyCall, trigger: TriggerParams): TransactionInstruction {
    const spec = exitSpecOf({
      kind: TRIGGER_KIND_NAME[trigger.kind] ?? "stopLoss",
      trigger: trigger.triggerPrice,
      worst: trigger.worstPrice,
      size: trigger.size,
      secret: trigger.secret,
    });
    return this.next.setTrigger(this.onMarket(call), { ...spec, expiry: trigger.expiry });
  }

  /** Cancels the exit `aimCancel` named: on the next layout an exit is cancelled by its handle, never by its kind. */
  override cancelTrigger(call: OrderKeyCall, kind: number): TransactionInstruction {
    const key = handleKey(call.marketId, TRIGGER_KIND_NAME[kind] ?? "stopLoss");
    const handle = this.aimed.get(key);
    this.aimed.delete(key);
    if (handle === undefined) throw new Error("no exit was named to cancel on this market");
    return this.next.cancelTrigger(this.onMarket(call), handle);
  }

  /** `set_margin_mode_v4` for the call's market. */
  setMarginMode(call: OrderKeyCall, isolated: boolean): TransactionInstruction {
    return this.margin.setMarginMode(
      { ...this.pooled(call), poolPages: this.pages.poolPages ?? [] },
      isolated,
    );
  }

  /** `move_isolated_v4`: into the market's bucket when `amount` is positive, out of it when negative. */
  moveIsolated(call: OrderKeyCall, amount: bigint): TransactionInstruction {
    return this.margin.moveIsolated(
      {
        ...this.pooled(call),
        poolPages: this.pages.poolPages ?? [],
        riskPages: this.pages.riskPages,
      },
      amount,
    );
  }
}

/**
 * The owner's account calls (open, replace order keys, deposit) in the next
 * layout's form, which the program takes in place of the current ones once it
 * runs the next layout. The proofs an owner signs are the same message on both.
 * `principal` names the sidecar on a collateral deposit, which an exchange
 * whose pool is on needs.
 */
export class NextAccountCalls extends Instructions {
  private readonly next: InstructionsV4;
  private readonly principal: boolean;

  constructor(programId: PublicKey, principal = false) {
    super(programId);
    this.next = new InstructionsV4(programId);
    this.principal = principal;
  }

  override openTrader(
    gate: PublicKey,
    owner: PublicKey,
    orderKeys: PublicKey[],
  ): TransactionInstruction {
    return this.next.openTrader(gate, owner, orderKeys);
  }

  override openTraderSigned(
    gate: PublicKey,
    owner: PublicKey,
    orderKeys: PublicKey[],
    expiresAt: bigint,
  ): TransactionInstruction {
    return this.next.openTraderSigned(gate, owner, orderKeys, expiresAt);
  }

  override setOrderKeys(owner: PublicKey, orderKeys: PublicKey[]): TransactionInstruction {
    return this.next.setOrderKeys(owner, orderKeys);
  }

  override setOrderKeysSigned(
    owner: PublicKey,
    orderKeys: PublicKey[],
    nonce: number,
    expiresAt: bigint,
  ): TransactionInstruction {
    return this.next.setOrderKeysSigned(owner, orderKeys, nonce, expiresAt);
  }

  override deposit(
    depositor: PublicKey,
    from: PublicKey,
    token: CustodyToken,
    owner: PublicKey,
    asset: AssetKind,
    amount: bigint,
  ): TransactionInstruction {
    return this.next.deposit(depositor, from, token, owner, asset, amount, this.principal);
  }
}

/** The next layout's collateral deposit, out of the depositor's token account `from`, crediting `owner`'s seat. */
export function nextDepositInstruction(
  programId: PublicKey,
  depositor: PublicKey,
  from: PublicKey,
  token: CustodyToken,
  owner: PublicKey,
  atoms: bigint,
  principal: boolean,
): TransactionInstruction {
  return new InstructionsV4(programId).deposit(
    depositor,
    from,
    token,
    owner,
    { collateral: true },
    atoms,
    principal,
  );
}

/**
 * The next layout's collateral withdrawal, signed by the owner, into `to`.
 * `woundDown` names the markets being closed that the seat holds, so each
 * position on one is valued at its settlement price.
 */
export function nextWithdrawInstruction(
  programId: PublicKey,
  owner: PublicKey,
  to: PublicKey,
  token: CustodyToken,
  atoms: bigint,
  pages: Pick<NextPages, "riskPages" | "poolPages" | "principal"> & {
    woundDown?: readonly number[];
  },
): TransactionInstruction {
  return new InstructionsV4(programId).withdraw(
    owner,
    to,
    token,
    { collateral: true },
    atoms,
    pages.riskPages,
    pages.poolPages,
    pages.principal,
    [...(pages.woundDown ?? [])],
  );
}

/** The slots a seat holds positions in directly; only these can be held in isolated margin. */
export const NEXT_INLINE_SLOTS = BUCKETS;

/** What the next layout's view states beyond the package's own decoding of it. */
export interface NextViewRead {
  view: View;
  /** Bit `k` says inline slot `k` is held in isolated margin. */
  isolatedMask: number;
  /** The isolated bucket's cash of the market the view last synced; null when that market is in cross margin or not held. */
  bucketCash: { marketId: number; cash: bigint } | null;
  /** How many positions the seat keeps beyond its inline slots, which the view does not list. */
  pooledPositions: number;
}

export function decodeNextView(viewData: Uint8Array): NextViewRead {
  return {
    view: decodeView(viewData),
    isolatedMask: isolatedMaskAt(viewData, VIEW_SEAT_AT),
    bucketCash: viewBucketCash(viewData),
    pooledPositions: viewOverflow(viewData).overflowCount,
  };
}

/** Whether a position in physical slot `slot` is held in isolated margin, by the view's isolated byte. */
export function slotIsolated(slot: number | null, isolatedMask: number): boolean {
  return isIsolated({ slot } as Parameters<typeof isIsolated>[0], isolatedMask);
}

/** The launch table's base decimals by base symbol, which a build pins for the next layout's markets. */
export const NEXT_LAUNCH_BASES: ReadonlyMap<string, number> = new Map(
  LAUNCH_MARKETS.map((market) => [market.symbol.toUpperCase(), market.baseDecimals]),
);
