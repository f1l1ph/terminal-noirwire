import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  readNextMarketState,
  readNextRoot,
  type AccountReads,
  type NextRoot,
} from "../rollup/nextLayoutRead";
import type { CustodyToken } from "../rollup/sdk";
import {
  nextDepositInstruction,
  nextWithdrawInstruction,
  type NextPages,
  type RiskRow,
} from "../rollup/sdkNext";
import { depositKeyAccount } from "./depositKey";
import type { TransferPins } from "./guard";
import type { SolanaRpc } from "./solanaRpc";
import { associatedTokenAddress } from "./tokenAccounts";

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
  rows: ReadonlyMap<number, Pick<RiskRow, "settledAt">>,
): NextTransferLayout {
  const { riskPages, poolPages, principal } = root.pages;
  return {
    pages: { riskPages, poolPages, principal },
    profitWaitSeconds: root.profitWaitSeconds,
    settledAt: [...rows.values()].map((row) => row.settledAt),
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
  const { rows } = await readNextMarketState(reads, programId, {
    riskPages: root.pages.riskPages,
    withExt: [],
  });
  return nextTransferLayoutOf(root, rows);
}

/** Who a collateral transfer is between: the program and its token, and the owner whose seat it credits or debits. */
export interface TransferParties {
  pins: Pick<TransferPins, "programId" | "mint">;
  owner: PublicKey;
  token: CustodyToken;
}

/** The deposit key's collateral deposit into the owner's seat on the next layout, out of the key's rollup balance. */
export function nextKeyDepositInstruction(
  { pins, owner, token }: TransferParties,
  key: PublicKey,
  atoms: bigint,
  pages: NextTransferPages,
): TransactionInstruction {
  return nextDepositInstruction(
    pins.programId,
    key,
    depositKeyAccount(key, pins.mint),
    token,
    owner,
    atoms,
    pages.principal,
  );
}

/** The owner's collateral withdrawal on the next layout, into their own token account in the rollup. */
export function nextSeatWithdrawInstruction(
  { pins, owner, token }: TransferParties,
  atoms: bigint,
  pages: NextTransferPages,
): TransactionInstruction {
  return nextWithdrawInstruction(
    pins.programId,
    owner,
    associatedTokenAddress(owner, pins.mint),
    token,
    atoms,
    pages,
  );
}
