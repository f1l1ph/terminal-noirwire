import { PublicKey, type Keypair } from "@solana/web3.js";
import nacl from "tweetnacl";
import { MAINNET_PINS } from "../rollup/pins";
import type { KeyWithdrawal } from "../trading/types";
import { rememberToken } from "../rollup/redact";
import { QUOTE_DECIMALS } from "../rollup/markets";
import { isSignInChallenge } from "../rollup/keys";
import { isMainnetOwnerSigner } from "../rollup/mainnetOwner";
import { signChecked } from "../rollup/ownerSend";
import {
  connectWithToken,
  decodeExchangeAccount,
  programAddresses,
  signInWithExpiry,
  type CustodyToken,
} from "../rollup/sdk";
import type { OwnerSigner } from "../wallet/ownerSigner";
import type { TransferPins } from "./guard";
import { createJournal, indexedDbStorage, type Journal } from "./journal";
import { tryLockOwner } from "./lock";
import { createTransferEnv, type ExchangePort, type TransferEnv } from "./operation";
import { readNextTransferLayout, type NextTransferLayout } from "./nextLayout";
import { layoutOfWord, type ExchangeLayout } from "../rollup/layout";
import {
  PaymentsError,
  createPaymentsApi,
  mainnetRelayTerms,
  paymentsLogin,
  type PaymentsApi,
  type PaymentsApiOptions,
} from "./payments";
import { createDepositSponsorApi, type DepositSponsorApi } from "./depositSponsor";

export { mainnetRelayTerms };
import type { Clock, SolanaRpc } from "./solanaRpc";

/** The program, the token and the rollup validator a mainnet build moves money through, from the pins and nothing else. */
export function mainnetTransferPins(): TransferPins {
  return {
    programId: new PublicKey(MAINNET_PINS.programId),
    mint: new PublicKey(MAINNET_PINS.usdcMint),
    validator: new PublicKey(MAINNET_PINS.validator),
  };
}

export interface ExchangeFacts {
  paused: boolean;
  minSeatDeposit: bigint;
  sealed: boolean;
  token: CustodyToken;
  perpMarketIds: number[];
  /** The layout the exchange account's own word names; read as the current one where it is not given. */
  layout?: ExchangeLayout;
}

/** The Exchange account as the transfers need it, read fresh each time from the pinned program's own address. */
export async function readExchange(
  reader: Pick<SolanaRpc, "getAccountInfo">,
): Promise<ExchangeFacts> {
  const address = programAddresses(mainnetTransferPins().programId).exchange;
  const account = await reader.getAccountInfo(address, "confirmed");
  if (!account) throw new Error("the exchange account is not readable here");
  const exchange = decodeExchangeAccount(account.data);
  const collateral = exchange.tokens[exchange.collateralToken];
  if (!collateral) throw new Error("the exchange account names no collateral token");
  const perpMarketIds: number[] = [];
  for (let id = 0; id < 32; id += 1) if ((exchange.perpMarkets >>> id) & 1) perpMarketIds.push(id);
  return {
    paused: exchange.paused,
    minSeatDeposit: exchange.minSeatDeposit,
    sealed: collateral.custodyVisibility === "sealed",
    token: { mint: collateral.mint, custodyNonce: collateral.custodyNonce },
    perpMarketIds,
    layout: layoutOfWord(exchange.layout),
  };
}

export interface MainnetTransferParts {
  /** The owner signer the trading path uses: the one `mainnetOwnerSigner` made, with the network check in front of every signature. */
  signer: OwnerSigner;
  solana: SolanaRpc;
  /** The rollup connection of the trading session, signed in as the owner. */
  rollup: SolanaRpc;
  /** Where the trading session's `rollup` connection points, which may carry its sign-in token: the deposit key signs in at the same rollup, without the token. */
  rollupEndpoint: string;
  /** The owner's deposit key, already stored on this browser (`loadOrCreateDepositKey`). */
  depositKey: Keypair;
  /** The rollup connection signed in as the deposit key; by default the key signs in itself, once, with no wallet. Tests pass their own. */
  depositRollup?: () => Promise<SolanaRpc>;
  /** Whether the owner has an open account on the exchange, as the trading session reads it. */
  accountOpen(): Promise<boolean>;
  /** Asks the exchange whether the owner's account holds a seat right now (a `sync_view`), which the first deposit takes if it does not. */
  confirmSeat(): Promise<boolean>;
  /** Given only where the deployment takes the owner's consent as a signed message: the seat's withdrawal is then signed by an order key and the wallet signs no rollup transaction. */
  withdrawByKey?: (atoms: bigint) => Promise<KeyWithdrawal>;
  /** How the deployment takes the owner's consent, read successfully. Anything else (`"unknown"`, from a read that failed) makes no env at all. */
  ownerAuth: "message" | "transaction" | "unknown";
  /** Reads the Exchange account; by default from `rollup`. Tests pass their own. */
  readExchange?: () => Promise<ExchangeFacts>;
  /** Reads what a transfer names on the next layout, only while the exchange runs it; by default from `rollup`. Tests pass their own. */
  readNextLayout?: () => Promise<NextTransferLayout>;
  /** The fee-sponsoring service; by default the pinned mainnet one. Tests pass their own. */
  payments?: PaymentsApi;
  /** The deposit service whose sponsor pays the network fees of a deposit's one wallet-signed transaction; by default the one at `simUrl`. Tests pass their own. */
  depositSponsor?: DepositSponsorApi;
  /** Where the deposit service answers, the simulation service's address. Needed unless `depositSponsor` is given. */
  simUrl?: string;
  journal?: Journal;
  clock?: Clock;
  newId?: () => string;
}

/** The rollup's address with any query (the sign-in token) and trailing slash removed. */
export function rollupBaseUrl(endpoint: string): string {
  const url = new URL(endpoint);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * The rollup signed in as `key`: its own signature answers the endpoint's
 * challenge, and only that (the same template check the owner's sign-in
 * makes), and the connection is made once and kept.
 */
export function signedInAsKey(key: Keypair, rollupRpcUrl: string): () => Promise<SolanaRpc> {
  let session: Promise<SolanaRpc> | null = null;
  const signIn = async () => {
    const { token } = await signInWithExpiry(rollupRpcUrl, key.publicKey, async (message) => {
      if (!isSignInChallenge(message, key.publicKey)) {
        throw new Error("the rollup asked this key to sign something that is not a sign-in");
      }
      return nacl.sign.detached(message, key.secretKey);
    });
    rememberToken(token);
    return connectWithToken(rollupRpcUrl, token);
  };
  return () =>
    (session ??= signIn().catch((error: unknown) => {
      session = null;
      throw error;
    }));
}

/**
 * The fee service's login for the deposit key and for no other owner, so the
 * service can read the key's rollup balance when the key withdraws it. The
 * key signs only a sign-in challenge naming itself, the same check its rollup
 * sign-in makes; the wallet is never asked.
 */
export function depositKeyLogin(
  key: Keypair,
  options: Pick<PaymentsApiOptions, "fetch" | "baseUrl" | "cluster" | "timeoutMs"> = {},
): (owner: PublicKey) => Promise<string | undefined> {
  return async (owner) => {
    if (!owner.equals(key.publicKey)) return undefined;
    return paymentsLogin(
      key.publicKey,
      async (challenge) => {
        if (!isSignInChallenge(challenge, key.publicKey)) {
          throw new PaymentsError(
            "NOT_A_SIGN_IN",
            "The fee service asked the deposit key to sign something that is not a sign-in, so nothing was signed. Nothing was sent.",
          );
        }
        return nacl.sign.detached(challenge, key.secretKey);
      },
      options,
    );
  };
}

const browserClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * The env the deposit and withdraw flows run in on mainnet. Everything that
 * decides where money goes is pinned in code: the program, the USDC mint and
 * the rollup validator, with the token's decimals; the exchange's collateral
 * token must be that mint (`createTransferEnv` refuses otherwise). The owner
 * signs only through the guarded signer, and every signature is checked with
 * `signedRefusal` (inside `signChecked`) after the flow has compared the
 * transaction with the one it means to send. A signer that is not the guarded
 * one is refused outright.
 */
export async function createMainnetTransferEnv(parts: MainnetTransferParts): Promise<TransferEnv> {
  if (!isMainnetOwnerSigner(parts.signer)) {
    throw new Error("Transfers sign only through the network-checked wallet signer.");
  }
  if (parts.ownerAuth !== "message" && parts.ownerAuth !== "transaction") {
    throw new Error(
      "The deployment's settings could not be read, so no transfer is started. Try again in a moment.",
    );
  }
  const ownerAuth = parts.ownerAuth;
  if (!parts.depositSponsor && !parts.simUrl) {
    throw new Error("The deposit service's address is not known, so no transfer is started.");
  }
  const depositSponsor =
    parts.depositSponsor ?? createDepositSponsorApi({ baseUrl: parts.simUrl as string });
  const pins = mainnetTransferPins();
  const readFresh = parts.readExchange ?? (() => readExchange(parts.rollup));
  const exchange = await readFresh();
  const readNext =
    parts.readNextLayout ??
    (() => readNextTransferLayout(parts.rollup, pins.programId, parts.signer.publicKey));
  const next = exchange.layout === "next" ? await readNext() : null;
  const port: ExchangePort = {
    accountOpen: parts.accountOpen,
    read: async () => {
      const fresh = await readFresh();
      return { paused: fresh.paused, minSeatDeposit: fresh.minSeatDeposit };
    },
    confirmSeat: parts.confirmSeat,
    token: exchange.token,
    perpMarketIds: async () => (await readFresh()).perpMarketIds,
    next,
  };
  return createTransferEnv({
    owner: parts.signer.publicKey,
    pins,
    decimals: QUOTE_DECIMALS,
    sealed: exchange.sealed,
    solana: parts.solana,
    rollup: parts.rollup,
    depositKey: parts.depositKey,
    depositRollup:
      parts.depositRollup ?? signedInAsKey(parts.depositKey, rollupBaseUrl(parts.rollupEndpoint)),
    exchange: port,
    withdrawByKey: parts.withdrawByKey,
    ownerAuth,
    payments:
      parts.payments ?? createPaymentsApi({ authorization: depositKeyLogin(parts.depositKey) }),
    depositSponsor,
    journal: parts.journal ?? createJournal(indexedDbStorage()),
    lock: (owner) => tryLockOwner(owner),
    signChecked: (transaction, chain, caps) => signChecked(parts.signer, transaction, chain, caps),
    clock: parts.clock ?? browserClock,
    newId: parts.newId ?? (() => crypto.randomUUID()),
  });
}
