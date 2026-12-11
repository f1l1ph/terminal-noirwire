import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FundsSection, { type DepositRequest } from "@/components/FundsSection";
import type { WalletIdentity } from "@/lib/trading/types";

vi.mock("@/lib/env", () => ({ env: { solanaRpcUrl: "http://127.0.0.1:1" } }));
vi.mock("@/components/TransferRecords", () => ({
  TransferRecords: () => <p>Pending transfer record</p>,
}));

const identity = {
  address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  signer: { publicKey: { toBase58: () => "x" } },
} as unknown as WalletIdentity;

const REQUEST: DepositRequest = { from: "ticket", requestId: 1 };

function funds(depositRequest: DepositRequest | null, tradingAway = false): string {
  return renderToStaticMarkup(
    <FundsSection
      identity={identity}
      rollupReader={async () => {
        throw new Error("not used");
      }}
      confirmSeat={async () => true}
      unseated={false}
      withdrawByKey={null}
      ownerAuth="transaction"
      ownerAuthKnown
      accountOpen
      accountKnown
      tradingAway={tradingAway}
      collateral={null}
      onSettled={() => {}}
      depositRequest={depositRequest}
    />,
  );
}

describe("a deposit request from the order ticket", () => {
  it("opens the deposit form with Deposit chosen", () => {
    const html = funds(REQUEST);
    expect(html).toContain("Move USDC");
    expect(html).toContain('aria-label="Deposit amount (USDC)"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>Deposit</);
  });

  it("leaves the form closed when there is no request", () => {
    const html = funds(null);
    expect(html).not.toContain("Move USDC");
    expect(html).toContain("Add or withdraw USDC");
  });

  it("leaves the form closed when trading is on another device", () => {
    expect(funds(REQUEST, true)).not.toContain("Move USDC");
  });
});
