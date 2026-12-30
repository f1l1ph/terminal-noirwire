import {
  DelegationStatus,
  delegationRecordPdaFromDelegatedAccount,
  deriveEphemeralAta,
  parseDelegationRecordAccount,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import type { Connection, PublicKey } from "@solana/web3.js";

export const WALLET_BALANCE_ELSEWHERE =
  "This wallet's USDC balance is tied to another network, so money sent here could not be paid back to it. Nothing was sent, so please use another wallet.";

export const WALLET_BALANCE_ELSEWHERE_IN_KEY =
  "This wallet's USDC balance is tied to another network, so this deposit could not be paid back to it. Your USDC is safe in this browser's deposit key: press Return to wallet under transfers that need attention, then use another wallet.";

/**
 * Whether another validator than `validator` holds the owner's own balance
 * account. This rollup could then never pay the owner back, and anyone can
 * bring that about without the owner's signature. A read that fails throws.
 */
export async function walletBalanceElsewhere(
  solana: Pick<Connection, "getAccountInfo">,
  owner: PublicKey,
  mint: PublicKey,
  validator: PublicKey,
): Promise<boolean> {
  const balance = deriveEphemeralAta(owner, mint)[0];
  const record = parseDelegationRecordAccount(
    await solana.getAccountInfo(delegationRecordPdaFromDelegatedAccount(balance), "confirmed"),
  );
  return record.status === DelegationStatus.Delegated && !record.validator.equals(validator);
}
