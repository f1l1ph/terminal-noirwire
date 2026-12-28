import type { PublicKey } from "@solana/web3.js";
import {
  readNextMarketState,
  readNextRoot,
  type AccountReads,
  type NextMarketState,
  type NextRoot,
} from "../rollup/nextLayoutRead";
import { seatHoldingOf, windingDownToName, type SeatHolding } from "../rollup/nextMarkets";
import { programAddresses } from "../rollup/sdk";
import {
  decodeNextView,
  gateOpen,
  NEXT_GATE,
  type MarketExt,
  type NextPages,
  type RiskRow,
} from "../rollup/sdkNext";
import type { SolanaRpc } from "./solanaRpc";

/** The pages a collateral deposit or withdrawal names on the next layout, whether it moves the seat's principal, and the markets being closed a withdrawal values at their settlement price. */
export type NextTransferPages = Pick<NextPages, "riskPages" | "poolPages" | "principal"> & {
  woundDown: number[];
};

/** What a collateral transfer names, and what holds profit back, while the exchange runs the next layout. */
export interface NextTransferLayout {
  pages: NextTransferPages;
  /** How long profit above what was paid in waits after the last perp market settles. */
  profitWaitSeconds: number;
  /** When each market was last found unsettled, in the rollup's seconds; zero for never. */
  settledAt: bigint[];
}

/** `seat` is what the seat holds as its view lists it; null where that was not read. */
export function nextTransferLayoutOf(
  root: NextRoot,
  state: {
    rows: ReadonlyMap<number, Pick<RiskRow, "settledAt">>;
    exts: ReadonlyMap<number, Pick<MarketExt, "windDown">>;
  },
  seat: SeatHolding | null,
): NextTransferLayout {
  const { riskPages, poolPages, principal } = root.pages;
  const closing = [...state.exts].map(([marketId, ext]) => ({
    marketId,
    windDownPrice: ext.windDown.price,
  }));
  return {
    pages: {
      riskPages,
      poolPages,
      principal,
      woundDown: windingDownToName(closing, seat, gateOpen(root.gates, NEXT_GATE.sessions)),
    },
    profitWaitSeconds: root.profitWaitSeconds,
    settledAt: [...state.rows.values()].map((row) => row.settledAt),
  };
}

const anyClosing = (state: NextMarketState) =>
  [...state.exts.values()].some((ext) => ext.windDown.price !== 0n);

/** What the owner's view lists the seat as holding; null where the view cannot be read or decoded. */
async function seatHoldingFrom(
  reads: AccountReads,
  programId: PublicKey,
  owner: PublicKey,
): Promise<SeatHolding | null> {
  try {
    const view = await reads.getAccountInfo(programAddresses(programId).view(owner));
    return view ? seatHoldingOf(decodeNextView(view.data)) : null;
  } catch {
    return null;
  }
}

/**
 * Reads the root record, then the risk pages and market extensions it names,
 * at `confirmed`; and, only while a market is being closed, the owner's view,
 * to name the ones the seat holds.
 */
export async function readNextTransferLayout(
  reader: Pick<SolanaRpc, "getAccountInfo">,
  programId: PublicKey,
  owner: PublicKey,
): Promise<NextTransferLayout> {
  const reads: AccountReads = {
    getAccountInfo: (address) => reader.getAccountInfo(address, "confirmed"),
    getMultipleAccountsInfo: (addresses) =>
      Promise.all(addresses.map((address) => reader.getAccountInfo(address, "confirmed"))),
  };
  const root = await readNextRoot(reads, programId);
  const state = await readNextMarketState(reads, programId, root.pages);
  const seat = anyClosing(state) ? await seatHoldingFrom(reads, programId, owner) : null;
  return nextTransferLayoutOf(root, state, seat);
}
