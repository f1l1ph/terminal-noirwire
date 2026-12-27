import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEntry } from "@/components/OrderEntry";
import { TicketExitList } from "@/components/TicketExitList";
import {
  DEFAULT_EXIT_CAPABILITY,
  ticketExitListView,
  type ExitCapability,
  type ExitRow,
} from "@/lib/trading/exitList";
import type { Balance, MarketLimits } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;
const SOL = solPerp({ maxLeverage: 10, markPriceUpdatedAtMs: NOW });

const LIMITS: MarketLimits = {
  imBps: 1000,
  mmBps: 500,
  takerFeeBps: 5,
  liqPenaltyBps: 200,
  bandBps: 400,
  minSize: "0.001",
  minNotional: "1",
  positionCap: "1000",
  maxOpenOrders: 32,
};

const FUNDED: Balance = { asset: "nUSD", available: "100", reserved: "0", total: "100" };

function ticket(exitCapability?: ExitCapability): string {
  return renderToStaticMarkup(
    <OrderEntry
      market={SOL}
      mark={{ price: "150.000000", time: NOW }}
      now={NOW}
      hasWallet
      walletReady
      walletLocked={false}
      balances={{ nUSD: FUNDED }}
      collateral={FUNDED}
      accountError={null}
      accountLoaded
      onOrderUnknown={() => {}}
      unknownHold={null}
      onClearUnknownHold={() => {}}
      position={null}
      onCreateWallet={() => {}}
      onFund={async () => ({ kind: "noFaucet" })}
      grantAlreadyUsed={false}
      noFaucet={false}
      quoteSymbol="nUSD"
      placeOrder={async () => {
        throw new Error("unused");
      }}
      onOrderPlaced={() => {}}
      onTransferToSpot={null}
      supportsGoodFor={false}
      placeOrderPending={false}
      ownerAddress="owner"
      gate={null}
      makersListed={false}
      limits={LIMITS}
      applyExits={async () => ({ done: [], failure: null })}
      {...(exitCapability ? { exitCapability } : {})}
    />,
  );
}

const WIDE: ExitCapability = { takeProfits: 3, stopLosses: 2 };

function row(
  id: string,
  kind: ExitRow["kind"],
  price: string,
  size: ExitRow["size"] = { mode: "whole" },
): ExitRow {
  return { id, kind, input: { source: "price", text: price }, size };
}

function list(rows: ExitRow[], capability: ExitCapability = WIDE, open = true): string {
  const view = ticketExitListView({
    rows,
    long: true,
    entry: "150",
    size: "3",
    tick: "0.01",
    lot: "0.001",
    priceDecimals: 2,
    takerFeeBps: 5,
    capability,
  });
  return renderToStaticMarkup(
    <TicketExitList
      open={open}
      onToggle={() => {}}
      rows={rows}
      view={view}
      capability={capability}
      quoteUnit="USDC"
      onPrice={() => {}}
      onSize={() => {}}
      onRemove={() => {}}
      onAdd={() => {}}
      onLadder={() => true}
    />,
  );
}

describe("the ticket with the default capability", () => {
  it("renders exactly as it does without the flag", () => {
    expect(ticket(DEFAULT_EXIT_CAPABILITY)).toBe(ticket());
  });

  it("offers the single pair and no list", () => {
    const html = ticket();
    expect(html).toContain("Take profit / Stop loss");
    expect(html).not.toContain("Add take profit");
  });

  it("still offers the collapsed section once the flag allows more", () => {
    const html = ticket({ takeProfits: 3, stopLosses: 2 });
    expect(html).toContain("Take profit / Stop loss");
    expect(html).toContain('aria-expanded="false"');
  });
});

describe("the list of exits", () => {
  it("is collapsed until opened", () => {
    const html = list([], WIDE, false);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Add take profit");
  });

  it("offers a row for each exit with price, percent, size and remove", () => {
    const html = list([row("a", "takeProfit", "160"), row("b", "stopLoss", "140")]);
    expect(html).toContain('aria-label="Take profit 1 price"');
    expect(html).toContain("Take profit 1 percent from your entry");
    expect(html).toContain('aria-label="Take profit 1 size"');
    expect(html).toContain("Whole order");
    expect(html).toContain('aria-label="Remove take profit 1"');
    expect(html).toContain('aria-label="Stop loss 1 price"');
  });

  it("offers to close the whole order, never the whole position, and says what it covers", () => {
    const html = list([row("a", "takeProfit", "160")]);
    expect(html).toContain("Whole order");
    expect(html).not.toContain("Whole position");
    expect(html).toContain("These close only what this order opens.");
  });

  it("explains why nothing more can be added once the limit is reached, in terms of the order", () => {
    const few = list([row("a", "takeProfit", "160")]);
    expect(few).not.toContain("An order can carry at most");
    const kinds = ["takeProfit", "takeProfit", "takeProfit", "stopLoss", "stopLoss"] as const;
    const full = list(kinds.map((kind, index) => row(`r${index}`, kind, "160")));
    expect(full).toContain("An order can carry at most 3 take profits and 2 stop losses.");
    expect(full).not.toContain("This position");
    const eight = list(
      Array.from({ length: 8 }, (_, index) => row(`e${index}`, "takeProfit", "160")),
      { takeProfits: 8, stopLosses: 8 },
    );
    expect(eight).toContain("An order can carry at most 8 take profits and stop losses.");
  });

  it("says in plain words that a later exit is set only when the market has room", () => {
    const html = list([row("a", "takeProfit", "160"), row("b", "takeProfit", "170")]);
    expect(html).toContain("Set only if the market has room for it.");
    expect(html).not.toContain("room on the position");
  });

  it("shows an amount field only for a row sized by amount", () => {
    const whole = list([row("a", "takeProfit", "160")]);
    expect(whole).not.toContain("Take profit 1 amount");
    const amount = list([row("a", "takeProfit", "160", { mode: "amount", text: "1" })]);
    expect(amount).toContain('aria-label="Take profit 1 amount"');
  });

  it("shows what each row closes and its result", () => {
    const html = list([row("a", "takeProfit", "160", { mode: "amount", text: "1" })]);
    expect(html).toContain("Closes 33.3% of this order at 160.00");
    expect(html).toContain("Estimated profit +");
    expect(html).toContain("If every take profit fills in order");
  });

  it("hints quietly at rows that are not guaranteed, and only those", () => {
    const html = list([
      row("a", "takeProfit", "160", { mode: "amount", text: "1" }),
      row("b", "takeProfit", "170", { mode: "amount", text: "1" }),
    ]);
    expect(html.match(/Set only if the market has room/g)).toHaveLength(1);
  });

  it("disables adding once a kind is at its limit", () => {
    const html = list([row("a", "stopLoss", "140"), row("b", "stopLoss", "130")]);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Add stop loss<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Add take profit<\/button>/);
  });

  it("offers the even-split helper when more than one take profit is allowed", () => {
    expect(list([])).toContain("Spread evenly");
    expect(list([], { takeProfits: 1, stopLosses: 3 })).not.toContain("Spread evenly");
  });

  it("says why a row is refused, tied to its fields", () => {
    const html = list([row("a", "takeProfit", "140")]);
    expect(html).toContain("has to be above your entry price");
    const alert = /<p id="([^"]+)" role="alert"/.exec(html);
    expect(alert).not.toBeNull();
    expect(html.split(`aria-describedby="${alert?.[1] ?? ""}"`).length).toBeGreaterThan(2);
  });

  it("uses fluid columns, so it fits the narrowest width", () => {
    const html = list([row("a", "takeProfit", "160")]);
    expect(html).toContain("minmax(0,1fr)");
    expect(html).not.toMatch(/w-\[\d+px\]/);
  });
});
