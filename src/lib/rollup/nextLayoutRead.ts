import type { PublicKey } from "@solana/web3.js";
import {
  decodeNextMarketExt,
  decodeNextRoot,
  nextAddresses,
  nextMarketsWithExt,
  nextPagesOf,
  profitWaitSeconds,
  riskRowsOf,
  type MarketExt,
  type NextPages,
  type RiskRow,
} from "./sdkNext";

interface StoredAccount {
  data: Uint8Array;
}

/** The two reads of a rollup connection the next layout's public accounts are read with. */
export interface AccountReads {
  getAccountInfo(address: PublicKey): Promise<StoredAccount | null>;
  getMultipleAccountsInfo(addresses: PublicKey[]): Promise<(StoredAccount | null)[]>;
}

/** What the root record states for a trader's calls. */
export interface NextRoot {
  /** The feature switches (`NEXT_GATE`). */
  gates: number;
  pages: NextPages;
  /** How long profit above a seat's principal waits after the last market settles. */
  profitWaitSeconds: number;
}

export async function readNextRoot(
  connection: AccountReads,
  programId: PublicKey,
): Promise<NextRoot> {
  const account = await connection.getAccountInfo(nextAddresses(programId).root);
  if (!account) throw new Error("the exchange's root record is not readable here");
  const root = decodeNextRoot(account.data);
  return {
    gates: root.gates,
    pages: nextPagesOf(root, nextMarketsWithExt(account.data)),
    profitWaitSeconds: profitWaitSeconds(account.data),
  };
}

/** Each market's risk row and extension, by market id. One that is missing or does not decode is left out. */
export interface NextMarketState {
  rows: Map<number, RiskRow>;
  exts: Map<number, MarketExt>;
}

export async function readNextMarketState(
  connection: AccountReads,
  programId: PublicKey,
  pages: Pick<NextPages, "riskPages" | "withExt">,
): Promise<NextMarketState> {
  const addresses = nextAddresses(programId);
  const accounts = await connection.getMultipleAccountsInfo([
    ...pages.riskPages.map((page) => addresses.riskPage(page)),
    ...pages.withExt.map((marketId) => addresses.marketExt(marketId)),
  ]);
  const state: NextMarketState = { rows: new Map(), exts: new Map() };
  pages.riskPages.forEach((_, index) => {
    const account = accounts[index];
    if (!account) return;
    try {
      for (const [marketId, row] of riskRowsOf(account.data)) state.rows.set(marketId, row);
    } catch {
      // A page that does not decode leaves its markets without a row.
    }
  });
  pages.withExt.forEach((marketId, index) => {
    const account = accounts[pages.riskPages.length + index];
    if (!account) return;
    try {
      state.exts.set(marketId, decodeNextMarketExt(account.data));
    } catch {
      // An extension that does not decode leaves its market without one.
    }
  });
  return state;
}
