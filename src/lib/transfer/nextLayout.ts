import type { PublicKey } from "@solana/web3.js";
import {
  readNextMarketState,
  readNextRoot,
  type AccountReads,
  type NextRoot,
} from "../rollup/nextLayoutRead";
import type { NextPages, RiskRow } from "../rollup/sdkNext";
import type { SolanaRpc } from "./solanaRpc";

/** The pages a collateral deposit or withdrawal names on the next layout, and whether it moves the seat's principal. */
export type NextTransferPages = Pick<NextPages, "riskPages" | "poolPages" | "principal">;

/** What a collateral transfer names, and what holds profit back, while the exchange runs the next layout. */
export interface NextTransferLayout {
  pages: NextTransferPages;
  /** How long profit above what was paid in waits after the last perp market settles. */
  profitWaitSeconds: number;
  /** When each market was last found unsettled, in the rollup's seconds; zero for never. */
  settledAt: bigint[];
}

export function nextTransferLayoutOf(
  root: NextRoot,
  state: { rows: ReadonlyMap<number, Pick<RiskRow, "settledAt">> },
): NextTransferLayout {
  const { riskPages, poolPages, principal } = root.pages;
  return {
    pages: { riskPages, poolPages, principal },
    profitWaitSeconds: root.profitWaitSeconds,
    settledAt: [...state.rows.values()].map((row) => row.settledAt),
  };
}

/** Reads the root record, then the risk pages it names, at `confirmed`. */
export async function readNextTransferLayout(
  reader: Pick<SolanaRpc, "getAccountInfo">,
  programId: PublicKey,
): Promise<NextTransferLayout> {
  const reads: AccountReads = {
    getAccountInfo: (address) => reader.getAccountInfo(address, "confirmed"),
    getMultipleAccountsInfo: (addresses) =>
      Promise.all(addresses.map((address) => reader.getAccountInfo(address, "confirmed"))),
  };
  const root = await readNextRoot(reads, programId);
  const state = await readNextMarketState(reads, programId, {
    riskPages: root.pages.riskPages,
    withExt: [],
  });
  return nextTransferLayoutOf(root, state);
}
