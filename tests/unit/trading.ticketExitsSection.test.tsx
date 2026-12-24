import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEntry } from "@/components/OrderEntry";
import { MaxLossLine, TicketExits } from "@/components/TicketExits";
import { toFixedPoint } from "@/lib/trading/decimal";
import { ticketExitsView, type ExitInputs } from "@/lib/trading/ticketExits";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";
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

function view(inputs: ExitInputs, protect = false) {
  return ticketExitsView({
    long: true,
    entry: "150",
    size: "2",
    tick: "0.01",
    priceDecimals: 2,
    takerFeeBps: 5,
    liquidation: "120.00",
    collateral: "100",
    lot: "0.001",
    limits: LIMITS,
    inputs,
    protect,
  });
}

function section(open: boolean, inputs: ExitInputs, protect = false): string {
  return renderToStaticMarkup(
    <TicketExits
      open={open}
      onToggle={() => {}}
      view={view(inputs, protect)}
      long
      quoteUnit="USDC"
      shownDecimals={2}
      protect={protect}
      onProtectChange={() => {}}
      onChange={() => {}}
      onUseSafeStop={() => {}}
    />,
  );
}

const NONE: ExitInputs = { takeProfit: null, stopLoss: null };

describe("the take profit and stop loss section", () => {
  it("is collapsed until it is opened", () => {
    const html = section(false, NONE);
    expect(html).toContain("Take profit / Stop loss");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Protect me");
    expect(html).not.toContain("exit-take-profit");
  });

  it("opens on a price field and a percent field for each exit", () => {
    const html = section(true, NONE);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('id="exit-take-profit"');
    expect(html).toContain('id="exit-stop-loss"');
    expect(html).toContain("Take profit percent from your entry");
    expect(html).toContain("Stop loss percent from your entry");
    expect(html).toContain('role="switch"');
  });

  it("shows the other field in step and the estimated profit or loss under each", () => {
    const html = section(true, {
      takeProfit: { source: "percent", text: "10" },
      stopLoss: { source: "price", text: "140" },
    });
    expect(html).toContain('value="165.00"');
    expect(html).toContain('value="10"');
    expect(html).toContain("Estimated profit +29.68 USDC");
    expect(html).toContain("Estimated loss -20.29 USDC");
  });

  it("says why an exit on the wrong side is refused", () => {
    const html = section(true, { takeProfit: { source: "price", text: "140" }, stopLoss: null });
    expect(html).toContain("has to be above your entry price");
    expect(html).toContain('aria-invalid="true"');
  });

  it("warns, in plain words, about a stop loss past the liquidation price and offers the safe stop", () => {
    const html = section(true, { takeProfit: null, stopLoss: { source: "price", text: "119" } });
    expect(html).toContain("liquidated before the stop could act");
    expect(html).toContain("Use 126.00 USDC");
  });

  it("does not warn about a stop loss before the liquidation price", () => {
    const html = section(true, { takeProfit: null, stopLoss: { source: "price", text: "130" } });
    expect(html).not.toContain("before the stop could act");
  });

  it("shows the stop loss Protect me filled in", () => {
    const html = section(true, NONE, true);
    expect(html).toContain('value="126.00"');
    expect(html).toContain("You can change it");
  });

  it("says when no safe stop loss fits", () => {
    const html = renderToStaticMarkup(
      <TicketExits
        open
        onToggle={() => {}}
        view={{ ...view(NONE, true), protectPrice: null }}
        long
        quoteUnit="USDC"
        shownDecimals={2}
        protect
        onProtectChange={() => {}}
        onChange={() => {}}
        onUseSafeStop={() => {}}
      />,
    );
    expect(html).toContain("No safe stop loss fits at this size");
  });
});

describe("the most the trade can lose", () => {
  it("reads as one line from the stop loss", () => {
    const html = renderToStaticMarkup(
      <MaxLossLine maxLoss={{ basis: "stop", amount: toFixedPoint("20.29") }} quoteUnit="USDC" />,
    );
    expect(html).toContain("You can lose up to 20.29 USDC on this trade");
    expect(html).not.toContain("(est.)");
  });

  it("is marked an estimate when it comes from liquidation", () => {
    const html = renderToStaticMarkup(
      <MaxLossLine
        maxLoss={{ basis: "liquidation", amount: toFixedPoint("84.85") }}
        quoteUnit="USDC"
      />,
    );
    expect(html).toContain("up to 84.85 USDC on this trade");
    expect(html).toContain("(est.)");
  });
});

function ticket(extra: {
  applyExits: (() => Promise<{ done: string[]; failure: string | null }>) | null;
  position?: Position | null;
}): string {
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
      position={extra.position ?? null}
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
      applyExits={extra.applyExits}
    />,
  );
}

describe("the order ticket's exits", () => {
  const apply = async () => ({ done: [], failure: null });

  it("offers the section when exits can be set", () => {
    const html = ticket({ applyExits: apply });
    expect(html).toContain("Take profit / Stop loss");
    expect(html).toContain('aria-expanded="false"');
  });

  it("offers none when exits cannot be set", () => {
    expect(ticket({ applyExits: null })).not.toContain("Take profit / Stop loss");
  });

  it("offers none against a position already open in this market", () => {
    const held: Position = { market: SOL.id, size: "1.000", entryPrice: "150.000000" };
    expect(ticket({ applyExits: apply, position: held })).not.toContain("Take profit / Stop loss");
  });
});
