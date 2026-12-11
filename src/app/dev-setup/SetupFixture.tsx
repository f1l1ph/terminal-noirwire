"use client";

import { PublicKey } from "@solana/web3.js";
import { lazy, Suspense, useCallback, useState } from "react";
import { AccountSetup } from "@/components/AccountSetup";
import type { DepositRequest } from "@/components/FundsSection";
import { OrderEntry } from "@/components/OrderEntry";
import { QuestInviteDialog } from "@/components/QuestPoints";
import type { MarketInfo } from "@/lib/market-data/types";
import type {
  AccountStatus,
  Balance,
  MarketLimits,
  OpenAccountOutcome,
  OrderKeyState,
  WalletIdentity,
} from "@/lib/trading/types";

const FundsSection =
  process.env.NEXT_PUBLIC_DEPOSITS === "on"
    ? lazy(() => import("@/components/FundsSection"))
    : null;

type View = "setup" | "ticket" | "funds" | "quest";

const VIEWS: readonly View[] = ["setup", "ticket", "funds", "quest"];

const NOW = Date.now();

const MARKET: MarketInfo = {
  id: "NSOL-PERP",
  kind: "perp",
  base: "SOL",
  quote: "USDC",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "150.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
};

const LIMITS: MarketLimits = {
  imBps: 2000,
  mmBps: 1000,
  takerFeeBps: 5,
  bandBps: 500,
  minSize: "0.001000",
  minNotional: "1.000000",
  positionCap: "100.000000",
  maxOpenOrders: 10,
};

const NO_FUNDS: Balance = { asset: "USDC", available: "0", reserved: "0", total: "0" };

const FUNDS_IDENTITY = {
  address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  signer: { publicKey: new PublicKey("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU") },
} as unknown as WalletIdentity;

interface Scene {
  address: string | null;
  status: AccountStatus;
  needsInvite: boolean;
  outcome: OpenAccountOutcome | null;
  keys: OrderKeyState | null;
  funded: boolean | null;
}

const ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const START: Scene = {
  address: null,
  status: "unknown",
  needsInvite: false,
  outcome: null,
  keys: null,
  funded: null,
};

const CONNECTED: Scene = { ...START, address: ADDRESS };
const DECLINED: Scene = { ...CONNECTED, status: "declined" };
const ABSENT: Scene = { ...CONNECTED, status: "absent", needsInvite: true };
const REFUSED: Scene = {
  ...ABSENT,
  outcome: { kind: "refused", refusal: { kind: "notInvited" } },
};
const OPEN: Scene = { ...CONNECTED, status: "open" };
const KEYS_FAILED: Scene = {
  ...OPEN,
  keys: {
    stage: "failed",
    reason: "This browser would not store the trading keys.",
    failure: "key_storage_unavailable",
    seedPersisted: true,
  },
};
const KEYS_ELSEWHERE: Scene = {
  ...OPEN,
  keys: { stage: "elsewhere", cancelsStops: false, seedPersisted: true },
};
const KEYS_ELSEWHERE_STOPS: Scene = {
  ...OPEN,
  keys: { stage: "elsewhere", cancelsStops: true, seedPersisted: true },
};
const KEYS_MOVED: Scene = {
  ...OPEN,
  keys: { stage: "moved", cancelsStops: true, seedPersisted: true },
};
const KEYS_INSTALLING: Scene = { ...OPEN, keys: { stage: "installing", seedPersisted: true } };
const KEYS_READY: Scene = { ...OPEN, keys: { stage: "ready", seedPersisted: true } };
const DEPOSIT: Scene = { ...KEYS_READY, funded: false };

const SCENES: readonly { label: string; scene: Scene }[] = [
  { label: "Scene: not connected", scene: START },
  { label: "Scene: connected, status unknown", scene: CONNECTED },
  { label: "Scene: declined", scene: DECLINED },
  { label: "Scene: absent, invite needed", scene: ABSENT },
  { label: "Scene: open refused, not invited", scene: REFUSED },
  { label: "Scene: open", scene: OPEN },
  { label: "Scene: keys elsewhere", scene: KEYS_ELSEWHERE },
  { label: "Scene: keys elsewhere, stops", scene: KEYS_ELSEWHERE_STOPS },
  { label: "Scene: keys moved", scene: KEYS_MOVED },
  { label: "Scene: keys installing", scene: KEYS_INSTALLING },
  { label: "Scene: keys failed", scene: KEYS_FAILED },
  { label: "Scene: keys ready", scene: KEYS_READY },
  { label: "Scene: deposit step", scene: DEPOSIT },
];

/** The mainnet account setup on a page a test build can reach, stepped through its states by buttons. */
export function SetupFixture() {
  const [scene, setScene] = useState<Scene>(START);
  const [view, setView] = useState<View>("setup");
  const [depositRequest, setDepositRequest] = useState<DepositRequest | null>(null);
  const requestDeposit = useCallback((from: DepositRequest["from"]) => {
    setView("funds");
    setDepositRequest({ from, requestId: Date.now() });
  }, []);
  const clearDepositRequest = useCallback(() => setDepositRequest(null), []);
  const setupPanel = (
    <AccountSetup
      address={scene.address}
      status={scene.status}
      needsInvite={scene.needsInvite}
      opening={false}
      outcome={scene.outcome}
      onOpen={() => setScene(REFUSED)}
      onRecheck={async () => {}}
      keys={scene.keys}
      onMoveHere={() => setScene(KEYS_INSTALLING)}
      funded={scene.funded}
      depositsOpen
    />
  );
  return (
    <main className="bg-base text-ink mx-auto flex min-h-dvh max-w-sm flex-col gap-4 p-3">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Fixture views">
        {VIEWS.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={view === item}
            className="border-line text-ink min-h-9 rounded border px-2 text-[11px]"
            onClick={() => setView(item)}
          >
            View: {item}
          </button>
        ))}
      </div>
      {view === "ticket" && (
        <OrderEntry
          market={MARKET}
          mark={{ price: "150.000000", time: NOW }}
          now={NOW}
          hasWallet
          walletReady
          walletLocked={false}
          balances={{}}
          collateral={NO_FUNDS}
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
          quoteSymbol="USDC"
          placeOrder={async () => {
            throw new Error("The fixture places no orders.");
          }}
          onOrderPlaced={() => {}}
          onTransferToSpot={null}
          supportsGoodFor
          placeOrderPending={false}
          ownerAddress={FUNDS_IDENTITY.address}
          gate={null}
          makersListed={false}
          limits={LIMITS}
          compact
          setup={setupPanel}
          onRequestDeposit={() => requestDeposit("ticket")}
        />
      )}
      {view === "funds" && FundsSection && (
        <Suspense fallback={null}>
          <FundsSection
            identity={FUNDS_IDENTITY}
            rollupReader={null}
            confirmSeat={null}
            unseated={false}
            withdrawByKey={null}
            ownerAuth="message"
            ownerAuthKnown
            accountOpen
            accountKnown
            collateral={null}
            onSettled={() => {}}
            depositRequest={depositRequest}
            onDepositRequestHandled={clearDepositRequest}
            onBackToTrade={() => setView("ticket")}
          />
        </Suspense>
      )}
      {view === "quest" && <QuestInviteDialog owner={FUNDS_IDENTITY.address} funded={false} />}
      {view === "setup" && setupPanel}
      <div className="flex flex-wrap gap-1" role="group" aria-label="Fixture controls">
        {SCENES.map((item) => (
          <button
            key={item.label}
            type="button"
            className="border-line text-ink min-h-9 rounded border px-2 text-[11px]"
            onClick={() => setScene(item.scene)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </main>
  );
}
