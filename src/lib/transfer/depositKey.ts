import {
  delegateEataPermissionIx,
  delegateSpl,
  deriveEphemeralAta,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { SystemProgram, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  associatedTokenAddress,
  createAssociatedTokenAccountIdempotentIx,
  transferCheckedIx,
} from "./tokenAccounts";

/** The deposit key's token account, one address on Solana and in the rollup. */
export const depositKeyAccount = (key: PublicKey, mint: PublicKey) =>
  associatedTokenAddress(key, mint);

/** The deposit key's balance account, the one the token program delegates to the rollup. */
export const depositKeyBalance = (key: PublicKey, mint: PublicKey) =>
  deriveEphemeralAta(key, mint)[0];

/**
 * The wallet's half of the move, the only part it signs: the owner makes the
 * deposit key's token account if it is missing, pays `atoms` into it from the
 * owner's own, and sends the key `lamports` of SOL (none when 0) for the rent
 * and fees of the key's own half. The owner is the only signer.
 */
export function fundKeyInstructions(parts: {
  owner: PublicKey;
  key: PublicKey;
  mint: PublicKey;
  decimals: number;
  atoms: bigint;
  lamports: number;
}): TransactionInstruction[] {
  const { owner, key, mint, decimals, atoms, lamports } = parts;
  const account = depositKeyAccount(key, mint);
  return [
    createAssociatedTokenAccountIdempotentIx(owner, account, key, mint),
    transferCheckedIx(associatedTokenAddress(owner, mint), mint, account, owner, atoms, decimals),
    ...(lamports > 0
      ? [SystemProgram.transfer({ fromPubkey: owner, toPubkey: key, lamports })]
      : []),
  ];
}

/**
 * The wallet's one transaction of a deposit, without its compute budget: the
 * sponsor makes the deposit key's token account if it is missing (and pays its
 * rent), the owner pays that account the deposit plus the relay fee the key's
 * own gasless move will cost, and the owner pays the sponsor its fee. The
 * sponsor pays the network fee. The deposit key signs too, as the account the
 * creation names, which lets the deposit service see that the wallet controls
 * the key it is asked to fund; the owner signs first, the key second.
 */
export function fundSponsoredInstructions(parts: {
  owner: PublicKey;
  key: PublicKey;
  sponsor: PublicKey;
  mint: PublicKey;
  decimals: number;
  /** The deposit itself, in atoms. */
  atoms: bigint;
  /** What the gasless service takes from the key's token account on top of the deposit. */
  relayFeeAtoms: bigint;
  /** What the sponsor is paid in all: its fee, and on top of it the account setup fee when it makes the key's token account. */
  sponsorFeeAtoms: bigint;
  /** Whether the key's token account does not exist yet, so the sponsor makes it and lays out its rent. When it exists the creation instruction stays, as a no-op that names the key, but its payer is the owner, so the sponsor lays out nothing. */
  createAccount: boolean;
}): TransactionInstruction[] {
  const { owner, key, sponsor, mint, decimals, atoms, relayFeeAtoms, sponsorFeeAtoms } = parts;
  const account = depositKeyAccount(key, mint);
  const wallet = associatedTokenAddress(owner, mint);
  const create = createAssociatedTokenAccountIdempotentIx(
    parts.createAccount ? sponsor : owner,
    account,
    key,
    mint,
  );
  create.keys[2] = { ...create.keys[2], isSigner: true };
  return [
    create,
    transferCheckedIx(wallet, mint, account, owner, atoms + relayFeeAtoms, decimals),
    transferCheckedIx(
      wallet,
      mint,
      associatedTokenAddress(sponsor, mint),
      owner,
      sponsorFeeAtoms,
      decimals,
    ),
  ];
}

/**
 * The deposit key's payment of its tokens back to the owner's token account:
 * signed by the key, then by the sponsor as fee payer. When the owner's account
 * exists it is the one transfer of `atoms`. When it does not, the sponsor makes
 * it and lays out its rent, so the key pays the sponsor `rentFeeAtoms` out of
 * `atoms` and the owner is paid the rest.
 */
export function returnSponsoredInstructions(parts: {
  owner: PublicKey;
  key: PublicKey;
  sponsor: PublicKey;
  mint: PublicKey;
  decimals: number;
  /** The key's whole balance, in atoms. */
  atoms: bigint;
  /** Whether the owner's token account does not exist yet. */
  createAccount: boolean;
  /** What the sponsor is paid out of `atoms` for making the owner's account; read only when it makes it. */
  rentFeeAtoms: bigint;
}): TransactionInstruction[] {
  const { owner, key, sponsor, mint, decimals, atoms } = parts;
  const source = depositKeyAccount(key, mint);
  const destination = associatedTokenAddress(owner, mint);
  if (!parts.createAccount) {
    return [transferCheckedIx(source, mint, destination, key, atoms, decimals)];
  }
  return [
    createAssociatedTokenAccountIdempotentIx(sponsor, destination, owner, mint),
    transferCheckedIx(source, mint, destination, key, atoms - parts.rentFeeAtoms, decimals),
    transferCheckedIx(
      source,
      mint,
      associatedTokenAddress(sponsor, mint),
      key,
      parts.rentFeeAtoms,
      decimals,
    ),
  ];
}

/**
 * The deposit key's half: its `atoms` go into the rollup as the key's own
 * balance, with the key as payer, as the one authority over its tokens and as
 * the only signer, so the wallet never sees it. A private balance also gets
 * its permission on the key's first move.
 */
export async function moveKeyInstructions(parts: {
  key: PublicKey;
  mint: PublicKey;
  validator: PublicKey;
  atoms: bigint;
  sealed: boolean;
  /** Whether the key's balance account does not exist yet. */
  first: boolean;
  vaultMissing: boolean;
  shuttleId?: number;
}): Promise<TransactionInstruction[]> {
  const { key, mint, validator, atoms, sealed, first, vaultMissing, shuttleId } = parts;
  const instructions = await delegateSpl(key, mint, atoms, {
    validator,
    idempotent: !first,
    payer: key,
    initVaultIfMissing: vaultMissing,
    private: sealed,
    shuttleId,
  });
  if (sealed && first) {
    instructions.push(delegateEataPermissionIx(key, depositKeyBalance(key, mint), validator));
  }
  return instructions;
}

/** The deposit key's payment of `atoms` of its own tokens back to the owner's token account, which it makes first if it was closed meanwhile: signed and paid by the key alone. */
export const returnKeyInstructions = (parts: {
  owner: PublicKey;
  key: PublicKey;
  mint: PublicKey;
  decimals: number;
  atoms: bigint;
}): TransactionInstruction[] => [
  createAssociatedTokenAccountIdempotentIx(
    parts.key,
    associatedTokenAddress(parts.owner, parts.mint),
    parts.owner,
    parts.mint,
  ),
  transferCheckedIx(
    depositKeyAccount(parts.key, parts.mint),
    parts.mint,
    associatedTokenAddress(parts.owner, parts.mint),
    parts.key,
    parts.atoms,
    parts.decimals,
  ),
];
