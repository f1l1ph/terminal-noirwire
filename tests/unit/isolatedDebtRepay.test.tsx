import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BucketDebtRow, SettledDebtNotices } from "@/components/IsolatedMargin";
import { chainMarginAdapter } from "@/lib/trading/chainAdapters";
import type { AdapterResult } from "@/lib/trading/marginAdapter";
import { USDC } from "./support/rollupFixtures";
import {
  NEXT_WALLET,
  nextRead,
  nextResult,
  nextSetup,
  nextView,
} from "./support/nextLayoutFixtures";

const MARKET = "NSOL-PERP";

/** A flat isolated bucket whose cash the test moves, as another session would. */
function chain(start: { cash: bigint; base?: bigint }) {
  const bucket = {
    cash: start.cash,
    base: start.base ?? 0n,
    syncedMarket: 0,
    sampledMarket: 0 as number | null,
  };
  const view = () => {
    const read = nextView(bucket.base);
    read.snapshot.marketId = bucket.syncedMarket;
    return read;
  };
  const moveIsolated = vi.fn(async () => nextResult());
  const { rollup } = nextSetup({
    view,
    client: { syncView: async () => nextResult(), moveIsolated },
    next: {
      readView: async () =>
        nextRead(view(), {
          isolatedMask: 1,
          bucketCash:
            bucket.sampledMarket === null
              ? null
              : { marketId: bucket.sampledMarket, cash: bucket.cash },
        }),
    },
  });
  return { bucket, rollup, moveIsolated };
}

function buttonIn(node: ReactNode): ReactElement<{ onClick: () => void }> | null {
  if (Array.isArray(node)) return node.map(buttonIn).find(Boolean) ?? null;
  if (!isValidElement<{ children?: ReactNode; onClick: () => void }>(node)) return null;
  return node.type === "button" ? node : buttonIn(node.props.children);
}

/** Presses Repay on the row as the account read when it was drawn, after `meanwhile` has run. */
async function pressRepay(setup: ReturnType<typeof chain>, meanwhile: () => void) {
  const { rollup } = setup;
  const state = await rollup.fetchState(NEXT_WALLET);
  const calls = {
    setMarginMode: async () => ({ ok: true as const }),
    moveIsolatedMargin: (market: string, amount: string) =>
      rollup.moveIsolatedMargin(NEXT_WALLET, market, amount),
    repayIsolatedDebt: (market: string, owed: string) =>
      rollup.repayIsolatedDebt(NEXT_WALLET, market, owed),
  };
  const adapter = chainMarginAdapter(null, state, calls);
  let sent: Promise<AdapterResult> | null = null;
  const row = BucketDebtRow({
    debt: adapter.debts()[0],
    adapter,
    quoteSymbol: "USDC",
    disabled: false,
    busy: false,
    failure: null,
    onSent: (request) => {
      sent = request;
    },
  });
  meanwhile();
  buttonIn(row)?.props.onClick();
  return sent as unknown as Promise<AdapterResult>;
}

const CHANGED = {
  ok: false,
  reason: "The debt changed since it was shown, so nothing was sent.",
};

const UNREAD = {
  ok: false,
  reason: "The debt could not be checked, so nothing was sent. Try again.",
};

describe("repaying an isolated debt", () => {
  it("sends exactly the debt while it still stands as shown", async () => {
    const setup = chain({ cash: -100n });
    expect(await pressRepay(setup, () => {})).toEqual({ ok: true });
    expect(setup.moveIsolated.mock.calls).toEqual([[0, 100n]]);
  });

  it.each([
    ["was repaid elsewhere", { cash: 0n }],
    ["left money over", { cash: 25n * USDC }],
    ["shrank", { cash: -40n }],
    ["grew", { cash: -101n }],
    ["now has a position", { base: 2_000n }],
  ])("sends nothing when the bucket %s", async (_case, change) => {
    const setup = chain({ cash: -100n });
    expect(await pressRepay(setup, () => Object.assign(setup.bucket, change))).toEqual(CHANGED);
    expect(setup.moveIsolated).not.toHaveBeenCalled();
  });

  it("still says why once the row has gone", () => {
    const failures = { [MARKET]: CHANGED.reason };
    const gone = renderToStaticMarkup(<SettledDebtNotices debts={[]} failures={failures} />);
    expect(gone).toContain(CHANGED.reason);
    const listed = [{ market: MARKET, owed: "0.000040" }];
    expect(renderToStaticMarkup(<SettledDebtNotices debts={listed} failures={failures} />)).toBe(
      "",
    );
  });

  it("shows the account what the bucket now owes", async () => {
    const setup = chain({ cash: -100n });
    await pressRepay(setup, () => {
      setup.bucket.cash = -40n;
    });
    const state = await setup.rollup.fetchState(NEXT_WALLET);
    expect(state.marginModes?.[MARKET]?.bucketMargin).toBe("-0.000040");
  });

  it("sends nothing when the bucket cannot be read", async () => {
    const setup = chain({ cash: -100n });
    const result = await pressRepay(setup, () => {
      setup.bucket.syncedMarket = 1;
    });
    expect(result).toEqual(UNREAD);
    expect(setup.moveIsolated).not.toHaveBeenCalled();
  });

  it.each([
    ["has no cash sample", null],
    ["samples another market's cash", 1],
  ])(
    "sends nothing and stops showing the old debt when the isolated bucket %s",
    async (_case, sampledMarket) => {
      const setup = chain({ cash: -100n });
      const result = await pressRepay(setup, () => {
        setup.bucket.sampledMarket = sampledMarket;
      });
      expect(result).toEqual(UNREAD);
      expect(setup.moveIsolated).not.toHaveBeenCalled();
      const state = await setup.rollup.fetchState(NEXT_WALLET);
      expect(state.marginModes?.[MARKET]).toEqual({ mode: "isolated", bucketMargin: null });
    },
  );
});
