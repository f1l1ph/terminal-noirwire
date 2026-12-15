"use client";

import { Connection, PublicKey, type Keypair } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { track, trackOnce, type AnalyticsEvent, type DepositSource } from "@/lib/analytics";
import { failureReasonOf } from "@/lib/failureReason";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { isAvailableUnknown, transferableAmount } from "@/lib/trading/balanceDisplay";
import { envOwnerAuth } from "@/lib/trading/ownerAuthRead";
import type { Balance, KeyWithdrawal, WalletIdentity } from "@/lib/trading/types";
import {
  atomsText,
  balanceAtoms,
  checkAmount,
  firstDepositNeeds,
  tokenText,
  type AmountCheck,
} from "@/lib/transfer/amount";
import { deposit, recoverDepositKey } from "@/lib/transfer/deposit";
import { depositKeyLeftover, depositKeyOnSolana } from "@/lib/transfer/leftover";
import {
  createDepositSponsorApi,
  depositResultData,
  mainnetSponsorPin,
  sponsorPinRefusal,
  termsRefusal,
  type DepositTerms,
} from "@/lib/transfer/depositSponsor";
import { keyAccountMissing, minimumDepositAtoms } from "@/lib/transfer/sponsoredDeposit";
import {
  loadDepositKeyByPublicKey,
  loadOrCreateDepositKey,
  rotateDepositKey,
} from "@/lib/transfer/depositKeyStore";
import { balanceIsPrivate, nextKeyIfRetirable } from "@/lib/transfer/keyPrivacy";
import { dismissRollupSend } from "@/lib/transfer/dismiss";
import { createJournal, indexedDbStorage } from "@/lib/transfer/journal";
import { checkDepositStorage } from "@/lib/transfer/storageGuard";
import {
  createMainnetTransferEnv,
  mainnetRelayTerms,
  mainnetTransferPins,
  readExchange,
} from "@/lib/transfer/mainnetEnv";
import {
  OWNER_SETUP_LAMPORTS,
  ownerBalanceDelegated,
  rollupSendState,
  type TransferEnv,
} from "@/lib/transfer/operation";
import { failureLine, outcomeLine, solText, type OutcomeLine } from "@/lib/transfer/outcomeCopy";
import { PHASE_LINES, withProgress, type Phase } from "@/lib/transfer/progress";
import { returnToWallet } from "@/lib/transfer/returnToWallet";
import { canStartTransfer, giveBack, resumeRecord } from "@/lib/transfer/resume";
import { readTokenBalance } from "@/lib/transfer/solanaRpc";
import { associatedTokenAddress } from "@/lib/transfer/tokenAccounts";
import { movedDeposits, returnKeyLeftover } from "@/lib/transfer/keyReturn";
import { sweepKeySol } from "@/lib/transfer/keySweep";
import { finishCompleted, withdraw } from "@/lib/transfer/withdraw";
import { QUOTE_DECIMALS } from "@/lib/rollup/markets";
import { MOVING_FUNDS_AWAY_NOTE } from "@/lib/trading/openCopy";
import { needsAcknowledgement, recordAcknowledgement } from "@/lib/trading/realMoneyAck";
import { browserLocalStorage } from "@/lib/wallet";
import { RealMoneyDialog } from "@/components/OrderDialogs";
import { btnGhost, btnPrimary, input, sectionLabel } from "@/components/ui/styles";
import { TransferRecords, type RecordsEngine } from "@/components/TransferRecords";

type Kind = "deposit" | "withdraw";

/** A button elsewhere on the page asking for the deposit form; applied once per `requestId`. */
export interface DepositRequest {
  from: Exclude<DepositSource, "account">;
  requestId: number;
}

/** The deposit key a record names, found through the record itself or the transfer it belongs to (a return's id is its deposit's id and a suffix). */
async function keyNamedByRecord(owner: string, recordId: string): Promise<string | undefined> {
  const records = await createJournal(indexedDbStorage()).unfinished(owner);
  const own = records.find((record) => record.id === recordId);
  const parent = records.find((record) => recordId.startsWith(`${record.id}.`));
  return (own ?? parent)?.depositKey;
}

/** What a deposit or withdrawal costs and the least it moves, from the fee service's pinned terms. */
const RELAY = mainnetRelayTerms();
const SOL_DECIMALS = 9;
const FEE_TEXT = tokenText(RELAY.feeAtoms, QUOTE_DECIMALS);
const MINIMUM_TEXT = tokenText(RELAY.minAtoms, QUOTE_DECIMALS);
const SPONSOR_PIN = mainnetSponsorPin();
/** Whether this build pins no deposit sponsor, in which case no deposit starts. */
const SPONSOR_UNPINNED = sponsorPinRefusal(SPONSOR_PIN) !== null;

/** What the deposit service asks, as this page knows it: still loading, checked against the pins, or unusable with the words to show. */
type DepositTermsState =
  | { state: "loading" }
  | { state: "ready"; terms: DepositTerms }
  | { state: "unavailable"; text: string };

/** Counts `event` the first time it mounts in this page load. */
function CountOnce({ event }: { event: AnalyticsEvent }) {
  useEffect(() => trackOnce(event, event), [event]);
  return null;
}

interface WalletFunds {
  /** Null while unknown: a read that failed is never shown as zero. */
  usdc: bigint | null;
  lamports: bigint | null;
}

const AMOUNT_MESSAGES: Record<
  Exclude<AmountCheck, { ok: true }>["reason"],
  (kind: Kind) => string
> = {
  empty: () => "",
  invalid: () => "Enter a number such as 5 or 0.25.",
  "too-many-decimals": () => "USDC has six decimal places at most.",
  zero: () => "Enter an amount above zero.",
  "above-limit": (kind) =>
    kind === "deposit"
      ? "That is more than the USDC in your wallet."
      : "That is more than your free collateral.",
  "limit-unknown": (kind) =>
    kind === "deposit"
      ? "Your wallet's USDC could not be read, or it holds none yet."
      : "Free collateral is not known yet.",
};

/**
 * Everything that moves USDC between the wallet and the account, and the
 * records of transfers that did not finish. Loaded only by a build with
 * deposits on. The owner signs through the same network-checked signer the
 * trading path uses, and every env is made fresh for the action it serves.
 */
export default function FundsSection({
  identity,
  rollupReader,
  confirmSeat,
  unseated,
  withdrawByKey,
  ownerAuth,
  ownerAuthKnown,
  ownerAuthUnreadable = false,
  accountOpen,
  accountKnown,
  tradingAway = false,
  collateral,
  onSettled,
  depositRequest = null,
  onDepositRequestHandled = () => {},
  onBackToTrade = null,
}: {
  /** Opens the deposit form with the amount field focused; `onDepositRequestHandled` is called once it is taken, so a request is never applied twice. */
  depositRequest?: DepositRequest | null;
  onDepositRequestHandled?: () => void;
  /** Phone only: where a finished deposit offers a way back to the order ticket. */
  onBackToTrade?: (() => void) | null;
  /** Trading is on another device: no new deposit or withdrawal starts here, while pending records and their recovery stay. */
  tradingAway?: boolean;
  identity: WalletIdentity | null;
  rollupReader: (() => Promise<Connection>) | null;
  /** Asks the exchange whether the account holds a seat right now; the first deposit takes one. */
  confirmSeat: (() => Promise<boolean>) | null;
  /** The account shows no seat, so the next deposit is the first and must meet any minimum the exchange sets. */
  unseated: boolean;
  /** Given only where the deployment takes the owner's consent as a signed message; the seat's withdrawal then needs no wallet signature. */
  withdrawByKey:
    | ((atoms: bigint, onSigned?: (raw: Uint8Array) => Promise<void>) => Promise<KeyWithdrawal>)
    | null;
  /** How the deployment takes the owner's consent, meaningful only once `ownerAuthKnown`. */
  ownerAuth: "message" | "transaction";
  /** False until that has been read successfully, so no transfer starts on a guess; a failed read keeps it false. */
  ownerAuthKnown: boolean;
  /** True when the read failed and is being retried: new transfers are paused and the page says so. */
  ownerAuthUnreadable?: boolean;
  accountOpen: boolean;
  /** False until the account's state has been read, so nothing acts on a guess about whether it is open. */
  accountKnown: boolean;
  collateral: Balance | null;
  /** Called when a transfer finished, so the account is read again. */
  onSettled: () => void;
}) {
  const signer = identity?.signer;
  const owner = identity?.address ?? null;
  const solana = useMemo(() => new Connection(env.solanaRpcUrl ?? "", "confirmed"), []);
  const accountOpenRef = useRef(accountOpen);
  useEffect(() => {
    accountOpenRef.current = accountOpen;
  }, [accountOpen]);

  /**
   * The env for one action. A transfer that moves money waits for the
   * deployment's settings to be read successfully (`ownerAuthKnown`), and a
   * read that failed is not taken as "transaction": nothing starts until it
   * resolves. A read of what a record already shows (`recovery`) may go on; it
   * is made under the conservative `message` answer, which picks no route and
   * lets the wallet sign nothing on the rollup.
   */
  const makeEnv = useCallback(
    async (
      recovery = false,
      choice: { forRecord?: string; startingDeposit?: boolean } = {},
    ): Promise<TransferEnv> => {
      if (!signer || !rollupReader || !confirmSeat) throw new Error("Connect a wallet first.");
      const auth = envOwnerAuth(
        ownerAuthKnown ? ownerAuth : ownerAuthUnreadable ? "unknown" : null,
        recovery,
      );
      const rollup = await rollupReader();
      const ownerKey = signer.publicKey.toBase58();
      const build = (depositKey: Keypair) =>
        createMainnetTransferEnv({
          signer,
          solana,
          rollup,
          rollupEndpoint: rollup.rpcEndpoint,
          depositKey,
          simUrl: env.simUrl,
          accountOpen: async () => accountOpenRef.current,
          confirmSeat,
          ownerAuth: auth,
          ...(withdrawByKey ? { withdrawByKey } : {}),
        });
      const current = await loadOrCreateDepositKey(ownerKey);
      const named = choice.forRecord
        ? await keyNamedByRecord(ownerKey, choice.forRecord)
        : undefined;
      const key = (named ? await loadDepositKeyByPublicKey(ownerKey, named) : null) ?? current;
      const first = await build(key);
      if (!choice.startingDeposit) return first;
      const next = await nextKeyIfRetirable(first, () => rotateDepositKey(ownerKey));
      return next ? build(next) : first;
    },
    [
      signer,
      rollupReader,
      confirmSeat,
      solana,
      withdrawByKey,
      ownerAuth,
      ownerAuthKnown,
      ownerAuthUnreadable,
    ],
  );

  const freeCollateral =
    collateral && !isAvailableUnknown(collateral)
      ? balanceAtoms(transferableAmount(collateral), QUOTE_DECIMALS)
      : null;

  const latest = useRef({ freeCollateral, onSettled });
  useEffect(() => {
    latest.current = { freeCollateral, onSettled };
  }, [freeCollateral, onSettled]);

  const engine = useMemo<RecordsEngine | null>(
    () =>
      signer && rollupReader && confirmSeat
        ? {
            judge: async (records) => {
              const transfer = await makeEnv(true);
              const judged: Record<string, Awaited<ReturnType<typeof rollupSendState>>["kind"]> =
                {};
              for (const record of records) {
                if (record.seat?.state === "pending") {
                  judged[record.id] = (
                    await rollupSendState(transfer, record.seat, record.id)
                  ).kind;
                }
              }
              return judged;
            },
            moved: async (records) => movedDeposits(await makeEnv(true), records),
            dismiss: async () => dismissRollupSend(await makeEnv(true)),
            settle: async () => finishCompleted(await makeEnv(true)),
            sweep: async () => sweepKeySol(await makeEnv(true)),
            resume: async (attention, report) => {
              const transfer = withProgress(
                await makeEnv(false, { forRecord: attention.id }),
                (step) => report(PHASE_LINES[step]),
              );
              const outcome = await resumeRecord(
                transfer,
                attention,
                latest.current.freeCollateral ?? 0n,
                { deposit, withdraw, returnToWallet },
                QUOTE_DECIMALS,
              );
              if (outcome.status === "done") latest.current.onSettled();
              const resumed = attention.operation === "deposit" ? "deposit" : "withdraw";
              return outcomeLine(resumed, outcome, QUOTE_DECIMALS).text;
            },
            leftover: async () => depositKeyLeftover(await makeEnv(true)),
            heldOnSolana: async () => depositKeyOnSolana(await makeEnv(true)),
            recover: async (report) => {
              const transfer = withProgress(await makeEnv(), (step) => report(PHASE_LINES[step]));
              const outcome = await recoverDepositKey(transfer);
              if (outcome.status === "done") latest.current.onSettled();
              return outcomeLine("deposit", outcome, QUOTE_DECIMALS).text;
            },
            returnLeftover: async (report) => {
              const transfer = withProgress(await makeEnv(), (step) => report(PHASE_LINES[step]));
              const outcome = await returnKeyLeftover(transfer);
              if (outcome.status === "done") latest.current.onSettled();
              return outcomeLine("withdraw", outcome, QUOTE_DECIMALS).text;
            },
            giveBack: async (attention, report) => {
              const transfer = withProgress(
                await makeEnv(false, { forRecord: attention.id }),
                (step) => report(PHASE_LINES[step]),
              );
              const outcome = await giveBack(transfer, attention, { returnToWallet });
              if (outcome.status === "done") latest.current.onSettled();
              return outcomeLine("withdraw", outcome, QUOTE_DECIMALS).text;
            },
          }
        : null,
    [signer, rollupReader, confirmSeat, makeEnv],
  );
  const [blocked, setBlocked] = useState(true);

  const [refreshKey, setRefreshKey] = useState(0);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("deposit");
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase | null>(null);
  const [result, setResult] = useState<OutcomeLine | null>(null);
  const [storageCaution, setStorageCaution] = useState(false);
  const [funds, setFunds] = useState<WalletFunds>({ usdc: null, lamports: null });
  /** Whether the wallet's balance account in the rollup exists and is delegated, which decides whether an exit needs any SOL; null while unknown. */
  const [ownerDelegated, setOwnerDelegated] = useState<boolean | null>(null);
  const [ackedBy, setAckedBy] = useState<string | null>(null);
  const [showAck, setShowAck] = useState(false);
  const [minSeatDeposit, setMinSeatDeposit] = useState<bigint | null>(null);
  const [depositTerms, setDepositTerms] = useState<DepositTermsState>({ state: "loading" });
  /** Whether the deposit key's token account does not exist yet, so the first deposit also pays to make it; null while unknown. */
  const [keyMissing, setKeyMissing] = useState<boolean | null>(null);
  const [focusRequests, setFocusRequests] = useState(0);
  const amountRef = useRef<HTMLInputElement>(null);

  const [taken, setTaken] = useState<{ id: number; applied: boolean } | null>(null);
  const takesRequest = depositRequest !== null && owner !== null;
  if (takesRequest && depositRequest.requestId !== taken?.id) {
    const applied = !tradingAway && phase === null;
    setTaken({ id: depositRequest.requestId, applied });
    if (applied) {
      setOpen(true);
      setKind("deposit");
      setResult(null);
      setFocusRequests((count) => count + 1);
    }
  }

  useEffect(() => {
    if (!takesRequest) return;
    if (taken?.applied) track("deposit_opened", { from: depositRequest.from });
    onDepositRequestHandled();
  }, [takesRequest, depositRequest, taken, onDepositRequestHandled]);

  useEffect(() => {
    if (focusRequests === 0) return;
    amountRef.current?.focus();
    amountRef.current?.scrollIntoView({ block: "nearest" });
  }, [focusRequests]);

  useEffect(() => {
    if (!open || kind !== "deposit" || !owner) return;
    let active = true;
    const { mint } = mainnetTransferPins();
    void loadOrCreateDepositKey(owner)
      .then(async (key) =>
        (await balanceIsPrivate(solana, key.publicKey, mint))
          ? true
          : keyAccountMissing(solana, key.publicKey, mint),
      )
      .then(
        (missing) => {
          if (active) setKeyMissing(missing);
        },
        () => {
          if (active) setKeyMissing(null);
        },
      );
    return () => {
      active = false;
    };
  }, [open, kind, owner, solana, refreshKey]);

  useEffect(() => {
    if (!open || kind !== "deposit") return;
    if (SPONSOR_UNPINNED) return;
    let active = true;
    void createDepositSponsorApi({ baseUrl: env.simUrl })
      .terms()
      .then(
        (terms) => {
          if (!active) return;
          setDepositTerms(
            termsRefusal(SPONSOR_PIN, terms)
              ? { state: "unavailable", text: "Deposits are not available right now." }
              : { state: "ready", terms },
          );
        },
        () => {
          if (active) {
            setDepositTerms({
              state: "unavailable",
              text: "Deposits are not available right now.",
            });
          }
        },
      );
    return () => {
      active = false;
    };
  }, [open, kind, refreshKey]);

  const readFunds = useCallback(async (): Promise<WalletFunds | null> => {
    if (!owner) return null;
    const key = new PublicKey(owner);
    const [lamports, usdc] = await Promise.all([
      solana.getBalance(key, "confirmed").then(
        (value) => BigInt(value),
        () => null,
      ),
      readTokenBalance(solana, associatedTokenAddress(key, mainnetTransferPins().mint)).catch(
        () => null,
      ),
    ]);
    return { usdc, lamports };
  }, [owner, solana]);

  useEffect(() => {
    if (!open || kind !== "withdraw" || !owner) return;
    let active = true;
    const pins = mainnetTransferPins();
    void ownerBalanceDelegated(solana, new PublicKey(owner), pins.mint, pins.validator).then(
      (delegated) => {
        if (active) setOwnerDelegated(delegated);
      },
      () => {
        if (active) setOwnerDelegated(null);
      },
    );
    return () => {
      active = false;
    };
  }, [open, kind, owner, solana, refreshKey]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void readFunds()
      .then((read) => {
        if (active && read) setFunds(read);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, readFunds, refreshKey]);

  useEffect(() => {
    if (!open || !unseated || !rollupReader) return;
    let active = true;
    void rollupReader()
      .then((reader) => readExchange(reader))
      .then(
        (facts) => {
          if (active) setMinSeatDeposit(facts.minSeatDeposit);
        },
        () => {
          if (active) setMinSeatDeposit(null);
        },
      );
    return () => {
      active = false;
    };
  }, [open, unseated, rollupReader, refreshKey]);

  if (!owner || !signer) return null;

  const sponsorTerms =
    !SPONSOR_UNPINNED && depositTerms.state === "ready" && keyMissing !== null
      ? depositTerms.terms
      : null;
  /** The one-time fee for making the deposit key's token account, owed only by the first deposit. */
  const setupFee = sponsorTerms && keyMissing ? sponsorTerms.rentFeeAtoms : 0n;
  const depositFees = sponsorTerms ? RELAY.feeAtoms + sponsorTerms.feeAtoms + setupFee : null;
  const depositMinimum = sponsorTerms ? minimumDepositAtoms(RELAY, sponsorTerms) : RELAY.minAtoms;
  const limit =
    kind === "deposit"
      ? funds.usdc === null || depositFees === null
        ? null
        : funds.usdc > depositFees
          ? funds.usdc - depositFees
          : 0n
      : freeCollateral;
  const typed = checkAmount(text, QUOTE_DECIMALS, limit);
  const firstDeposit =
    kind === "deposit" && unseated && minSeatDeposit !== null && minSeatDeposit > 0n
      ? firstDepositNeeds(minSeatDeposit, QUOTE_DECIMALS)
      : null;
  const belowFirstMinimum =
    firstDeposit !== null && typed.ok && minSeatDeposit !== null && typed.atoms < minSeatDeposit;
  const belowMinimum =
    typed.ok && typed.atoms < (kind === "deposit" ? depositMinimum : RELAY.minAtoms);
  const check: AmountCheck =
    belowFirstMinimum || belowMinimum || (kind === "deposit" && sponsorTerms === null)
      ? { ok: false, reason: "empty" }
      : typed;
  const busy = phase !== null;
  const lacksFee = kind === "withdraw" && funds.usdc !== null && funds.usdc < RELAY.feeAtoms;
  const exitNeedsSol = kind === "withdraw" && ownerDelegated === false;
  const needsSolFor = exitNeedsSol ? OWNER_SETUP_LAMPORTS : null;
  const lacksSol =
    needsSolFor !== null && funds.lamports !== null && funds.lamports < BigInt(needsSolFor);
  const noSolNeeded = !(kind === "withdraw" && ownerDelegated !== true);

  async function submit() {
    if (!check.ok) return;
    setResult(null);
    setPhase("preparing");
    if (kind === "deposit") track("deposit_submitted");
    try {
      if (kind === "deposit") {
        const stored = await checkDepositStorage({
          storage: typeof navigator === "undefined" ? undefined : navigator.storage,
          openRecords: () => createJournal(indexedDbStorage()).unfinished(owner as string),
        });
        setStorageCaution(stored.ok && !stored.persisted);
        if (!stored.ok) {
          track("deposit_result", { result: "storage_refused" });
          setResult({ tone: "error", text: stored.reason });
          return;
        }
      }
      const transfer = withProgress(
        await makeEnv(false, { startingDeposit: kind === "deposit" }),
        setPhase,
      );
      const amount = atomsText(check.atoms, QUOTE_DECIMALS);
      const outcome =
        kind === "deposit"
          ? await deposit(transfer, {
              amount,
              intent: { kind: "new" },
              ...(sponsorTerms && keyMissing !== null
                ? {
                    quote: {
                      sponsorFeeAtoms: sponsorTerms.feeAtoms,
                      setupFeeAtoms: setupFee,
                      relayFeeAtoms: RELAY.feeAtoms,
                    },
                  }
                : {}),
            })
          : await withdraw(transfer, {
              amount,
              freeCollateral: freeCollateral ?? 0n,
              intent: { kind: "new" },
            });
      if (kind === "deposit") track("deposit_result", depositResultData(outcome));
      setResult(outcomeLine(kind, outcome, QUOTE_DECIMALS));
      if (outcome.status === "done") {
        setText("");
        onSettled();
      }
    } catch (error) {
      if (kind === "deposit") {
        track("deposit_result", { result: "error", reason: failureReasonOf(error) });
      }
      setResult(failureLine(error));
    } finally {
      setPhase(null);
      setRefreshKey((count) => count + 1);
    }
  }

  const awayNote = tradingAway && (
    <p role="status" className="text-dim mt-1 text-[12px]">
      {MOVING_FUNDS_AWAY_NOTE}
    </p>
  );

  return (
    <div>
      <TransferRecords
        owner={owner}
        engine={engine}
        refreshKey={refreshKey}
        onBlocked={setBlocked}
        running={busy}
        accountKnown={accountKnown}
      />
      <div className="border-line-subtle border-b p-3">
        {!open ? (
          <>
            <button
              type="button"
              className={`${btnGhost} w-full px-3 text-[12px]`}
              disabled={tradingAway}
              onClick={() => {
                track("deposit_opened", { from: "account" });
                setOpen(true);
              }}
            >
              Add or withdraw USDC
            </button>
            {awayNote}
          </>
        ) : (
          <div>
            <p className={sectionLabel}>Move USDC</p>
            <div className="mt-2 flex gap-2" role="group" aria-label="Direction">
              {(["deposit", "withdraw"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={kind === choice}
                  disabled={busy}
                  onClick={() => {
                    setKind(choice);
                    setResult(null);
                  }}
                  className={`rounded-tile min-h-11 flex-1 border px-2 text-[12px] ${kind === choice ? "border-line-strong bg-elevated text-ink" : "border-line text-dim"}`}
                >
                  {choice === "deposit" ? "Deposit" : "Withdraw"}
                </button>
              ))}
            </div>
            <p className="text-faint tnum mt-2 text-[11px]">
              Wallet{" "}
              {funds.usdc === null
                ? "USDC unavailable"
                : formatMoney(atomsText(funds.usdc, QUOTE_DECIMALS), "USDC")}
              {needsSolFor !== null && (
                <>
                  {" · "}
                  {funds.lamports === null
                    ? "SOL unavailable"
                    : `${atomsText(funds.lamports, SOL_DECIMALS).replace(/0+$/, "").replace(/\.$/, "")} SOL`}
                </>
              )}
              {kind === "withdraw" && (
                <>
                  {" · "}Free collateral{" "}
                  {freeCollateral === null
                    ? "unavailable"
                    : formatMoney(atomsText(freeCollateral, QUOTE_DECIMALS), "USDC")}
                </>
              )}
            </p>
            {blocked && (
              <p role="status" className="text-dim mt-1 text-[12px]">
                A transfer is open or its record is still loading. Finish it or wait for it first; a
                new one cannot start until then.
              </p>
            )}
            {awayNote}
            {!accountOpen && !tradingAway && (
              <p className="text-dim mt-1 text-[12px]">Open your account before moving USDC.</p>
            )}
            {belowFirstMinimum && <CountOnce event="deposit_below_minimum" />}
            {lacksFee && (
              <p role="alert" className="text-danger mt-1 text-[12px]">
                A withdrawal costs {FEE_TEXT} USDC, taken from the USDC in your wallet, and your
                wallet holds less. Add some USDC first.
              </p>
            )}
            {lacksSol && needsSolFor !== null && (
              <p role="alert" className="text-danger mt-1 text-[12px]">
                {`Your wallet has no balance account in the rollup yet, and making one needs about ${solText(needsSolFor)} in your wallet, which holds less. Add SOL first.`}
              </p>
            )}
            <input
              ref={amountRef}
              className={`${input} mt-2`}
              inputMode="decimal"
              placeholder="0.00"
              value={text}
              disabled={busy}
              onChange={(event) => setText(event.target.value)}
              aria-label={`${kind === "deposit" ? "Deposit" : "Withdraw"} amount (USDC)`}
            />
            {firstDeposit !== null && (
              <p
                role={belowFirstMinimum ? "alert" : "status"}
                className={`mt-1 text-[12px] ${belowFirstMinimum ? "text-danger" : "text-dim"}`}
              >
                {firstDeposit}
              </p>
            )}
            {kind === "deposit" && (SPONSOR_UNPINNED || depositTerms.state === "unavailable") && (
              <p role="alert" className="text-danger mt-1 text-[12px]">
                {depositTerms.state === "unavailable"
                  ? depositTerms.text
                  : "Deposits are not available yet."}
              </p>
            )}
            {belowMinimum && (
              <p role="status" className="text-dim mt-1 text-[12px]">
                The smallest amount is{" "}
                {kind === "deposit"
                  ? tokenText(depositMinimum, QUOTE_DECIMALS)
                  : tokenText(RELAY.minAtoms, QUOTE_DECIMALS)}{" "}
                USDC.
              </p>
            )}
            {!check.ok && AMOUNT_MESSAGES[check.reason](kind) !== "" && (
              <p className="text-dim mt-1 text-[12px]">{AMOUNT_MESSAGES[check.reason](kind)}</p>
            )}
            {check.ok ? (
              <div className="bg-surface-raised rounded-tile border-line-subtle mt-2 border p-2.5">
                <p className="text-ink text-[13px]">
                  You are moving{" "}
                  <span className="tnum font-medium">{atomsText(check.atoms, QUOTE_DECIMALS)}</span>{" "}
                  USDC{" "}
                  {kind === "deposit"
                    ? "from your wallet to your trading account."
                    : "from your trading account to your wallet."}
                </p>
                <p className="text-faint mt-1 text-[11px]">
                  {kind === "deposit"
                    ? sponsorTerms
                      ? `Total from your wallet: ${tokenText(check.atoms + RELAY.feeAtoms + sponsorTerms.feeAtoms + setupFee, QUOTE_DECIMALS)} USDC. That is ${atomsText(check.atoms, QUOTE_DECIMALS)} USDC for your account, a ${tokenText(sponsorTerms.feeAtoms, QUOTE_DECIMALS)} USDC NoirWire deposit fee${setupFee > 0n ? `, a one-time ${tokenText(setupFee, QUOTE_DECIMALS)} USDC account setup fee` : ""} and a ${FEE_TEXT} USDC network relay fee. Your wallet will ask you to approve one transaction. It usually takes a minute or two; keep this page open.`
                      : "Checking the deposit fees."
                    : `Your wallet will ask you to approve ${withdrawByKey ? "one or two" : "two or three"} transactions. A ${FEE_TEXT} USDC fee is taken from the USDC in your wallet. ${noSolNeeded ? "You need no SOL. " : exitNeedsSol ? `Your wallet has no balance account in the rollup yet, so this also needs about ${solText(OWNER_SETUP_LAMPORTS)} once to make one. ` : ""}The USDC can take a few minutes to reach your wallet after the last approval; keep this page open.`}
                </p>
              </div>
            ) : (
              <p className="text-faint mt-1 text-[11px]">
                {kind === "deposit"
                  ? `Your wallet asks you to approve one transaction. Two small fees are added to the amount, and the smallest deposit is ${tokenText(depositMinimum, QUOTE_DECIMALS)} USDC.`
                  : `Your wallet asks you to approve ${withdrawByKey ? "one or two" : "two or three"} transactions. The fee is ${FEE_TEXT} USDC and the smallest withdrawal is ${MINIMUM_TEXT} USDC. A withdrawal can wait a few minutes for fresh prices.`}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className={`${btnGhost} flex-1 text-[12px]`}
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  setResult(null);
                }}
              >
                Close
              </button>
              <button
                type="button"
                className={`${btnPrimary} flex-1 text-[12px]`}
                disabled={
                  tradingAway ||
                  !canStartTransfer({
                    running: busy,
                    blocked,
                    amountOk:
                      check.ok &&
                      !lacksFee &&
                      !lacksSol &&
                      (kind !== "deposit" || sponsorTerms !== null),
                    accountOpen,
                    settingsKnown: ownerAuthKnown,
                  })
                }
                onClick={() => {
                  if (
                    kind === "deposit" &&
                    needsAcknowledgement(browserLocalStorage(), owner, ackedBy)
                  ) {
                    setShowAck(true);
                    return;
                  }
                  void submit();
                }}
              >
                {kind === "deposit" ? "Deposit" : "Withdraw"}
                {check.ok ? ` ${atomsText(check.atoms, QUOTE_DECIMALS)} USDC` : ""}
              </button>
            </div>
            {phase && (
              <p role="status" className="text-dim mt-2 text-[12px]">
                {PHASE_LINES[phase]}
              </p>
            )}
            {storageCaution && kind === "deposit" && (
              <p role="status" className="text-warning mt-2 text-[12px]">
                Your browser has not promised to keep this app&apos;s data. Until the deposit shows
                Done, do not clear site data, close private windows or switch browsers.
              </p>
            )}
            {result && (
              <p
                role={result.tone === "error" ? "alert" : "status"}
                className={`mt-2 text-[12px] ${result.tone === "error" ? "text-danger" : result.tone === "ok" ? "text-safe" : "text-dim"}`}
              >
                {result.text}
              </p>
            )}
            {onBackToTrade && kind === "deposit" && result?.tone === "ok" && (
              <button
                type="button"
                className={`${btnPrimary} mt-2 h-11 w-full text-[13px]`}
                onClick={onBackToTrade}
              >
                Back to Trade
              </button>
            )}
          </div>
        )}
      </div>
      {showAck && (
        <RealMoneyDialog
          onBack={() => setShowAck(false)}
          onAccept={() => {
            recordAcknowledgement(browserLocalStorage(), owner);
            setAckedBy(owner);
            setShowAck(false);
            void submit();
          }}
        />
      )}
    </div>
  );
}
