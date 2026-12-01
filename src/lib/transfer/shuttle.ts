import {
  EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
  deriveShuttleAta,
  deriveShuttleEphemeralAta,
  deriveShuttleWalletAta,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import type { PublicKey } from "@solana/web3.js";
import type { SolanaRpc, TokenBalance } from "./solanaRpc";
import { associatedTokenAddress } from "./tokenAccounts";

/**
 * The shuttle a gasless transfer was set up with, and what it takes to tell
 * that this transfer, and not some other credit to the same account, has
 * settled. The transaction that starts a gasless deposit or withdrawal only
 * creates a temporary shuttle account and delegates it; the move into or out
 * of the rollup follows on its own, and the shuttle is closed once it is done.
 * The shuttle's address is derived from the owner, the mint and the shuttle
 * number the service drew, so it belongs to this one transfer.
 */
export const shuttleAddress = (owner: PublicKey, mint: PublicKey, shuttleId: number): PublicKey =>
  deriveShuttleEphemeralAta(owner, mint, shuttleId)[0];

/**
 * Whether the shuttle account is gone from Solana. Asked only once the
 * transaction that makes it is confirmed, when it exists until the transfer
 * settles, so its absence is the transfer's own end and not an unrelated
 * state of the wallet.
 */
export async function shuttleClosed(
  solana: Pick<SolanaRpc, "getAccountInfo">,
  shuttle: PublicKey,
  commitment: "confirmed" | "finalized" = "confirmed",
) {
  return (await solana.getAccountInfo(shuttle, commitment)) === null;
}

/** How many signatures one page of a shuttle's history holds, and how many pages one look reads at most. */
const PAGE_SIZE = 100;
const MAX_PAGES = 6;

type Transaction = NonNullable<Awaited<ReturnType<SolanaRpc["getTransaction"]>>>;

const sum = (balances: TokenBalance[] | null | undefined, index: number, mint: string): bigint =>
  (balances ?? [])
    .filter((entry) => entry.accountIndex === index && entry.mint === mint)
    .reduce((total, entry) => total + BigInt(entry.uiTokenAmount.amount), 0n);

/**
 * Whether `found` is this withdrawal's own payment, from the data of the
 * transaction and nothing else. All of these must hold, and any other
 * account the wallet owns counts for nothing:
 * - it succeeded;
 * - THIS shuttle is a writable account in it (a transaction that only mentions
 *   the shuttle read-only, such as another shuttle's payout, is not its own);
 * - the owner's canonical USDC token account is in it and its balance rose by
 *   at least `atoms`;
 * - and the shuttle's own settlement is shown, one of: this shuttle's wallet
 *   token account or token account was debited by at least `atoms`; or an
 *   instruction of the ephemeral token program (the program that settles,
 *   merges and closes a shuttle), called directly or from another program such
 *   as the delegation program, names this exact shuttle account, its token
 *   account or its wallet token account among its accounts, and the owner's
 *   canonical USDC token account in that same instruction, so a call that
 *   only closes this shuttle beside another withdrawal's payment is not it.
 * A debit of the mint-wide vault never identifies the payout on its own: it is
 * the same for every shuttle of the mint.
 */
function isPayout(
  found: Transaction,
  parts: { shuttle: PublicKey; owner: PublicKey; mint: PublicKey; atoms: bigint },
): boolean {
  const { meta } = found;
  if (!meta || meta.err) return false;
  const message = found.transaction.message;
  const keys = message
    .getAccountKeys({ accountKeysFromLookups: meta.loadedAddresses })
    .keySegments()
    .flat()
    .map((key) => key.toBase58());
  const shuttleAt = keys.indexOf(parts.shuttle.toBase58());
  if (shuttleAt === -1 || !message.isAccountWritable(shuttleAt)) return false;
  const mint = parts.mint.toBase58();
  const ownerAccount = keys.indexOf(associatedTokenAddress(parts.owner, parts.mint).toBase58());
  if (ownerAccount === -1) return false;
  const credited =
    sum(meta.postTokenBalances, ownerAccount, mint) -
    sum(meta.preTokenBalances, ownerAccount, mint);
  if (credited < parts.atoms) return false;
  const program = keys.indexOf(EPHEMERAL_SPL_TOKEN_PROGRAM_ID.toBase58());
  const tokenProgramCalls = [
    ...message.compiledInstructions.map(({ programIdIndex, accountKeyIndexes }) => ({
      programIdIndex,
      accounts: accountKeyIndexes,
    })),
    ...(meta.innerInstructions ?? []).flatMap((group) => group.instructions),
  ].filter((call) => call.programIdIndex === program);
  if (program === -1 || tokenProgramCalls.length === 0) return false;
  const own = [
    deriveShuttleWalletAta(parts.mint, parts.shuttle),
    deriveShuttleAta(parts.shuttle, parts.mint)[0],
  ].map((account) => keys.indexOf(account.toBase58()));
  const debited = own.some(
    (at) =>
      at !== -1 &&
      sum(meta.preTokenBalances, at, mint) - sum(meta.postTokenBalances, at, mint) >= parts.atoms,
  );
  if (debited) return true;
  const named = new Set([shuttleAt, ...own.filter((at) => at !== -1)]);
  return tokenProgramCalls.some(
    (call) =>
      call.accounts.includes(ownerAccount) && call.accounts.some((account) => named.has(account)),
  );
}

const fetchTransaction = (solana: Pick<SolanaRpc, "getTransaction">, signature: string) =>
  solana.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 1 });

/** What a look for a withdrawal's payment found. */
export type PayoutLook =
  | { state: "found"; signature: string }
  /** The shuttle's history was read back to its setup transaction itself and holds no payment of this withdrawal. */
  | { state: "none" }
  /** The history ended or came back short before the setup transaction was reached, could not be read back that far within one look, or could not be read at all: incomplete, never evidence that nothing was paid. */
  | { state: "unscannable" };

/**
 * Looks for the transaction that paid this withdrawal to the owner: first the
 * one already verified and written down (`known`), else the shuttle's history,
 * paged backward with `before` from the newest until the setup transaction
 * (`setup`) is reached, at most `MAX_PAGES` pages. The wallet's balance is
 * never consulted: an unrelated credit would raise it and a spend would lower
 * it. Transactions that merely mention the closed shuttle as a read-only
 * account are not payments (`isPayout`).
 */
export async function findPayout(
  solana: Pick<SolanaRpc, "getSignaturesForAddress" | "getTransaction">,
  parts: {
    shuttle: PublicKey;
    owner: PublicKey;
    mint: PublicKey;
    atoms: bigint;
    setup: string;
    known?: string;
  },
): Promise<PayoutLook> {
  try {
    if (parts.known) {
      const found = await fetchTransaction(solana, parts.known);
      if (found && isPayout(found, parts)) return { state: "found", signature: parts.known };
    }
    let before: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const signatures = await solana.getSignaturesForAddress(
        parts.shuttle,
        { limit: PAGE_SIZE, ...(before ? { before } : {}) },
        "confirmed",
      );
      for (const { signature, err } of signatures) {
        if (signature === parts.setup) return { state: "none" };
        if (err) continue;
        const found = await fetchTransaction(solana, signature);
        if (found && isPayout(found, parts)) return { state: "found", signature };
      }
      if (signatures.length < PAGE_SIZE) return { state: "unscannable" };
      before = signatures[signatures.length - 1].signature;
    }
    return { state: "unscannable" };
  } catch {
    return { state: "unscannable" };
  }
}
