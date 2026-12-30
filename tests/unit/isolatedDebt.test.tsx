import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { BucketDebtRow } from "@/components/IsolatedMargin";
import { chainMarginAdapter } from "@/lib/trading/chainAdapters";
import type { MarginAdapter } from "@/lib/trading/marginAdapter";
import type { Position, TraderState } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const SOL = solPerp({});

const SOL_LONG: Position = {
  market: SOL.id,
  size: "1.000",
  entryPrice: "100",
  quote: "-100.000000",
  maintenanceMarginBps: 500,
};

function adapterOf(
  bucketMargin: string | null,
  options: {
    positions?: Record<string, Position>;
    mode?: "cross" | "isolated";
    repayIsolatedDebt?: (market: string, owed: string) => Promise<{ ok: true }>;
  } = {},
): MarginAdapter {
  const state: Pick<
    TraderState,
    "positions" | "openOrders" | "marginModes" | "freeDirectSlots" | "exitsHeld" | "exitsChecking"
  > = {
    positions: options.positions ?? {},
    openOrders: [],
    marginModes: { [SOL.id]: { mode: options.mode ?? "isolated", bucketMargin } },
    freeDirectSlots: 3,
  };
  return chainMarginAdapter(null, state, {
    setMarginMode: async () => ({ ok: true }),
    moveIsolatedMargin: async () => ({ ok: true }),
    repayIsolatedDebt: options.repayIsolatedDebt ?? (async () => ({ ok: true })),
  });
}

function dock(margin: MarginAdapter): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="positions"
      onTabChange={() => {}}
      positions={[]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={null}
      marketSettings={(id) => (id === SOL.id ? SOL : undefined)}
      marksByMarket={{}}
      now={1_800_000_000_000}
      hasWallet
      quoteSymbol="USDC"
      onTransfer={null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={null}
      cancellingOrderIds={new Set()}
      margin={margin}
    />,
  );
}

function buttonIn(node: ReactNode): ReactElement<{ onClick: () => void }> | null {
  if (Array.isArray(node)) return node.map(buttonIn).find(Boolean) ?? null;
  if (!isValidElement<{ children?: ReactNode; onClick: () => void }>(node)) return null;
  return node.type === "button" ? node : buttonIn(node.props.children);
}

describe("an isolated market left owing money with no position", () => {
  it("is listed with exactly what it owes", () => {
    expect(adapterOf("-52.000001").debts()).toEqual([{ market: SOL.id, owed: "52.000001" }]);
  });

  it("shows in the dock's positions with a button to repay it", () => {
    const html = dock(adapterOf("-52.500000"));
    expect(html).toContain("owes 52.50 USDC from a closed position");
    expect(html).toContain("Repay 52.50 USDC");
    expect(html).not.toContain("\u2014");
  });

  it("names a debt below a cent in full", () => {
    expect(dock(adapterOf("-0.000100"))).toContain("Repay 0.0001 USDC");
  });

  it("is not there for money left over, an unread bucket or a cross market", () => {
    for (const margin of [
      adapterOf("25.000000"),
      adapterOf("0.000000"),
      adapterOf(null),
      adapterOf("-5.000000", { mode: "cross" }),
    ]) {
      expect(margin.debts()).toEqual([]);
      expect(dock(margin)).not.toContain("Repay");
    }
  });

  it("is not a debt while the market still holds a position", () => {
    const margin = adapterOf("-5.000000", { positions: { [SOL.id]: SOL_LONG } });
    expect(margin.debts()).toEqual([]);
  });

  it("asks to repay exactly the debt on the market when repay is pressed", () => {
    const repayIsolatedDebt = vi.fn(async () => ({ ok: true as const }));
    const adapter = adapterOf("-52.000001", { repayIsolatedDebt });
    const onSent = vi.fn();
    const row = BucketDebtRow({
      debt: adapter.debts()[0],
      adapter,
      quoteSymbol: "USDC",
      disabled: false,
      busy: false,
      failure: null,
      onSent,
    });
    buttonIn(row)?.props.onClick();
    expect(repayIsolatedDebt.mock.calls).toEqual([[SOL.id, "52.000001"]]);
    expect(onSent).toHaveBeenCalledOnce();
  });
});
