import { permissionPdaFromAccount } from "@magicblock-labs/ephemeral-rollups-sdk";
import { depositKeyAccount, depositKeyBalance } from "./depositKey";
import { refuse, type Refused, type TransferEnv } from "./operation";
import { KEY_BALANCE_PRIVATE } from "./outcomeCopy";
import { readTokenBalance, type SolanaRpc } from "./solanaRpc";
import type { Keypair, PublicKey } from "@solana/web3.js";

/**
 * Whether `holder`'s balance account is private: its permission account exists
 * on Solana. The rollup refuses every order book transaction that names a
 * private balance, so a deposit key in this state can be returned to the wallet
 * but can never deposit, and an owner in this state cannot withdraw until the
 * balance is made public.
 */
export async function balanceIsPrivate(
  solana: Pick<SolanaRpc, "getAccountInfo">,
  holder: PublicKey,
  mint: PublicKey,
): Promise<boolean> {
  const permission = permissionPdaFromAccount(depositKeyBalance(holder, mint));
  return (await solana.getAccountInfo(permission, "confirmed")) !== null;
}

/**
 * The refusal for a step that would put the deposit key's balance through the
 * order book while the balance is private, or null when it is public. A read
 * that fails refuses too: nothing is sent on a guess.
 */
export async function privateKeyRefusal(env: TransferEnv): Promise<Refused | null> {
  try {
    if (!(await balanceIsPrivate(env.solana, env.depositKey.publicKey, env.mint))) return null;
  } catch {
    return refuse(
      "rollup-unreadable",
      "Solana could not be asked whether the deposit key's balance is private, so nothing is sent. Try again in a moment. Nothing was sent.",
    );
  }
  return refuse("key-balance-private", KEY_BALANCE_PRIVATE);
}

/**
 * Whether the deposit key can be left behind for a fresh one: its balance is
 * private, it holds no USDC on Solana, the rollup shows its balance at zero,
 * and no unfinished record names it. A rollup balance it cannot read, or any
 * read that fails, says no, so a key is never given up on a guess.
 */
export async function keyIsRetirable(env: TransferEnv): Promise<boolean> {
  const key = env.depositKey.publicKey;
  try {
    if (!(await balanceIsPrivate(env.solana, key, env.mint))) return false;
    const records = await env.journal.unfinished(env.owner.toBase58());
    if (records.some((record) => record.depositKey === key.toBase58())) return false;
    const onSolana = await readTokenBalance(env.solana, depositKeyAccount(key, env.mint));
    if (onSolana !== null && onSolana > 0n) return false;
    const inRollup = await readTokenBalance(
      await env.depositRollup(),
      depositKeyAccount(key, env.mint),
    );
    return inRollup === 0n;
  } catch {
    return false;
  }
}

/** The key to deposit with: the next one when the current key is private and empty, otherwise null. */
export async function nextKeyIfRetirable(
  env: TransferEnv,
  rotate: () => Promise<Keypair>,
): Promise<Keypair | null> {
  return (await keyIsRetirable(env)) ? rotate() : null;
}
