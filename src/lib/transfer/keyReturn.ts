import { atomsText } from "./amount";
import { MAX_KEY_TRANSFER_FEE_LAMPORTS } from "./computeBudget";
import { depositKeyAccount, returnKeyInstructions } from "./depositKey";
import { PublicKey } from "@solana/web3.js";
import { isKeySweep, legSends, type OperationRecord } from "./journal";
import { TOKEN_ACCOUNT_BYTES } from "./keyMoveCost";
import {
  POLL_MS,
  belowMinimum,
  depositKeyMissing,
  finishAllWhenFinal,
  keyHeldInRollup,
  reconciled,
  refuse,
  sendJournaled,
  sendSponsored,
  settledRollupSend,
  underLock,
  waiting,
  type Refused,
  type TransferEnv,
} from "./operation";
import { judgeSend } from "./send";
import { shuttleClosed } from "./shuttle";
import { sendSponsorReturn } from "./sponsoredDeposit";
import { pollUntil, readTokenBalance } from "./solanaRpc";
import { associatedTokenAddress } from "./tokenAccounts";
import type { WithdrawOutcome } from "./withdraw";

const RETURN_SUFFIX = ".return";

/** The id of the record of a deposit's return from the deposit key. */
export const keyReturnId = (depositId: string) => `${depositId}${RETURN_SUFFIX}`;

/** Whether a record is the deposit key's payment of its tokens back to the wallet, and not the token program's withdrawal. */
export const isKeyReturn = (record: Pick<OperationRecord, "step" | "sends">): boolean =>
  record.step === "return" && legSends(record, "return").length > 0;

/**
 * The ids of the staged deposits among `records` whose move into the rollup
 * is known to have landed, so their tokens are out of the key's account on
 * Solana. Reads only: a send that cannot be told is not counted.
 */
export async function movedDeposits(
  env: TransferEnv,
  records: readonly OperationRecord[],
): Promise<string[]> {
  const moved: string[] = [];
  for (const record of records) {
    for (const send of [...legSends(record, "move"), ...legSends(record, "key-relay")]) {
      const verdict = await judgeSend({
        journal: env.journal,
        owner: env.owner.toBase58(),
        id: record.id,
        connection: env.solana,
        send,
        clock: env.clock,
      });
      if (verdict === "landed") {
        moved.push(record.id);
        break;
      }
    }
  }
  return moved;
}

const recordNamed = async (env: TransferEnv, id: string) =>
  (await env.journal.unfinished(env.owner.toBase58())).find((candidate) => candidate.id === id);

/**
 * Sends the tokens a staged deposit left in the deposit key's token account on
 * Solana back to the owner's, signed and paid by the key alone, so it works
 * however the key's move into the rollup keeps failing. Only where the funding
 * landed and no move did; a move that may still land stops it, so it can never
 * repeat a send whose outcome is uncertain. Closes nothing: the key's token
 * account stays.
 */
export async function returnFromDepositKey(
  env: TransferEnv,
  deposit: OperationRecord,
  answer: string | undefined,
): Promise<WithdrawOutcome> {
  if (deposit.depositKey !== env.depositKey.publicKey.toBase58()) {
    return depositKeyMissing(deposit.id);
  }
  const funded = await reconciled(env, deposit.id, legSends(deposit, "fund"), answer);
  if ("status" in funded) return funded;
  if (!funded.landed) {
    return refuse(
      "nothing-to-return",
      "The payment to the deposit key did not land, so it holds nothing to send back. Nothing was sent.",
    );
  }
  const moved = await reconciled(env, deposit.id, legSends(deposit, "move"), answer);
  if ("status" in moved) return moved;
  if (moved.landed) {
    return refuse(
      "key-moved",
      "The USDC already moved into the rollup, so it cannot be sent back from here. Nothing was sent.",
    );
  }
  return sendKeyReturn(env, keyReturnId(deposit.id), deposit.id, answer);
}

/**
 * Sends the tokens a sponsored deposit left in the deposit key's token account
 * on Solana back to the owner's, signed by the key and sponsored by the deposit
 * sponsor, so no wallet signature and no SOL is needed. Only where the payment
 * to the key landed and the key's own move into the rollup did not; a move that
 * may still land stops it, so it can never repeat a send whose outcome is
 * uncertain.
 */
export async function returnSponsoredDeposit(
  env: TransferEnv,
  deposit: OperationRecord,
  answer: string | undefined,
): Promise<WithdrawOutcome> {
  if (deposit.depositKey !== env.depositKey.publicKey.toBase58()) {
    return depositKeyMissing(deposit.id);
  }
  const funded = await reconciled(env, deposit.id, legSends(deposit, "sponsor-fund"), answer);
  if ("status" in funded) return funded;
  if (!funded.landed) {
    return refuse(
      "nothing-to-return",
      "The payment to the deposit key did not land, so it holds nothing to send back. Nothing was sent.",
    );
  }
  const moved = await reconciled(env, deposit.id, legSends(deposit, "key-relay"), answer);
  if ("status" in moved) return moved;
  if (moved.landed) {
    const seat = await settledRollupSend(env, deposit.id, deposit.seat);
    if (seat === "landed") {
      return refuse(
        "deposit-landed",
        "The deposit into the seat landed, so the tokens are in the seat. Nothing was sent.",
      );
    }
    if (seat !== "none" && !("failed" in seat)) return seat;
    return returnFromKeyRollup(env, keyUnwindId(deposit.id), deposit.id, answer);
  }
  return sendKeyReturn(env, keyReturnId(deposit.id), deposit.id, answer, true);
}

const UNWIND_SUFFIX = ".unwind";
const KEY_WITHDRAWAL_ARRIVES_WITHIN_MS = 120_000;

/** The id of the record of a deposit's withdrawal from the deposit key's rollup balance to the key's own token account. */
export const keyUnwindId = (depositId: string) => `${depositId}${UNWIND_SUFFIX}`;

/** The deposit id a withdrawal record of `keyUnwindId` belongs to. */
export const unwindDepositId = (unwindId: string) => unwindId.slice(0, -UNWIND_SUFFIX.length);

/**
 * Takes what the deposit key holds in the rollup back to the wallet, in two
 * legs, each journaled before it is sent and never sent twice. First the key
 * withdraws its whole rollup balance to its own token account on Solana
 * through the gasless service, which takes its relay fee out of the amount
 * inside the rollup so the key needs nothing on Solana; the key signs it and
 * the wallet is never asked. Once that landed and its tokens show in the key's
 * account, the sponsored return pays them on to the wallet. A run that finds
 * either leg on record judges it and carries on from there.
 */
export async function returnFromKeyRollup(
  env: TransferEnv,
  unwindId: string,
  depositId: string,
  answer: string | undefined,
): Promise<WithdrawOutcome> {
  const key = env.depositKey.publicKey;
  const account = depositKeyAccount(key, env.mint);
  const record = await recordNamed(env, unwindId);
  const judged = await reconciled(env, unwindId, record?.sends ?? [], answer);
  if ("status" in judged) return judged;
  let landed = judged.landed;
  if (!landed) {
    const held = await keyHeldInRollup(env);
    if (held === null) {
      return refuse(
        "rollup-unreadable",
        "The rollup does not show the deposit key's balance. Nothing was sent.",
      );
    }
    const atoms = record ? BigInt(record.atoms) : held;
    if (atoms === 0n || held < atoms) {
      return refuse(
        "key-empty",
        "The deposit key holds no USDC in the rollup to send back. Nothing was sent.",
      );
    }
    const small = belowMinimum(env, atoms);
    if (small) return small;
    const before = (await readTokenBalance(env.solana, account)) ?? 0n;
    const sent = await sendSponsored(env, {
      id: unwindId,
      kind: "withdraw",
      step: "return",
      atoms,
      request: { kind: "withdraw", atoms, feeBalance: "ephemeral" },
      leg: "key-withdraw",
      before,
      moved: atoms,
      by: env.depositKey,
    });
    if ("status" in sent) {
      return sent.reason === "transaction-not-allowed"
        ? refuse(
            "key-return-stopped",
            "Taking your USDC back out of the rollup is not available right now. Your USDC is safe in the deposit key, and nothing was sent. Try again later.",
          )
        : sent;
    }
    const after = await reconciled(
      env,
      unwindId,
      (await recordNamed(env, unwindId))?.sends ?? [],
      answer,
    );
    if ("status" in after) return after;
    if (!after.landed) {
      return refuse(
        "key-return-stopped",
        "The withdrawal from the rollup did not land and cannot any more. Your USDC is still safe in the deposit key's rollup balance. Press Return to wallet under transfers that need attention to try again.",
      );
    }
    landed = after.landed;
  }
  const expected = BigInt(landed.before) + BigInt(landed.moved) - env.relay.feeAtoms;
  const shuttle = landed.shuttle ? new PublicKey(landed.shuttle) : null;
  const arrived = await pollUntil(
    async () => {
      if (!shuttle || !(await shuttleClosed(env.solana, shuttle))) return null;
      const balance = await readTokenBalance(env.solana, account);
      return balance !== null && balance >= expected ? balance : null;
    },
    env.clock,
    KEY_WITHDRAWAL_ARRIVES_WITHIN_MS,
    POLL_MS,
  );
  if (arrived === null) {
    return waiting(
      unwindId,
      `The withdrawal from the rollup was sent and is on its way to the deposit key, but its ${atomsText(expected - BigInt(landed.before), env.decimals)} USDC has not arrived yet. It is checked again when you come back, and nothing is sent again.`,
    );
  }
  const returned = await sendKeyReturn(env, keyReturnId(depositId), depositId, answer, true);
  if (returned.status === "done") await finishAllWhenFinal(env, [unwindId]);
  return returned;
}

/**
 * Takes back to the wallet what the deposit key still holds in the rollup when
 * no transfer is open, for a deposit whose record is gone: the same two legs
 * as `returnFromKeyRollup`, under a fresh id.
 */
export function returnKeyLeftover(env: TransferEnv): Promise<WithdrawOutcome> {
  return underLock(env, async () => {
    if (
      (await env.journal.unfinished(env.owner.toBase58())).some((record) => !isKeySweep(record))
    ) {
      return refuse(
        "unfinished-operation",
        "Another transfer is not finished yet. Finish it first. Nothing was sent.",
      );
    }
    const id = env.newId();
    const inRollup = await keyHeldInRollup(env);
    if (inRollup === null) {
      return refuse(
        "rollup-unreadable",
        "The rollup does not show the deposit key's balance. Nothing was sent.",
      );
    }
    if (inRollup === 0n) {
      const onSolana = await readTokenBalance(
        env.solana,
        depositKeyAccount(env.depositKey.publicKey, env.mint),
      );
      if (onSolana !== null && onSolana > 0n) {
        return sendKeyReturn(env, keyReturnId(id), id, undefined, true);
      }
    }
    return returnFromKeyRollup(env, keyUnwindId(id), id, undefined);
  });
}

/**
 * Refuses when the owner's token account is gone and the deposit key cannot
 * pay for making it again: its rent, the return's fee and the rent of the
 * key's own empty account must all be in the key, or the network would refuse
 * the return. Null when the account exists, or the key can afford it.
 */
async function lacksSolForReturn(env: TransferEnv, depositId: string): Promise<Refused | null> {
  const account = await env.solana.getAccountInfo(
    associatedTokenAddress(env.owner, env.mint),
    "confirmed",
  );
  if (account) return null;
  const [rent, own, held] = await Promise.all([
    env.solana.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_BYTES),
    env.solana.getMinimumBalanceForRentExemption(0),
    env.solana.getBalance(env.depositKey.publicKey, "confirmed"),
  ]);
  const needed = rent + own + MAX_KEY_TRANSFER_FEE_LAMPORTS;
  return held >= needed
    ? null
    : refuse(
        "key-needs-sol",
        `Your USDC token account in the wallet was closed, and the deposit key holds ${held} lamports of SOL, fewer than the ${needed} it needs to make it again and send your USDC back. Nothing was sent. Contact support with the transfer id ${depositId}.`,
      );
}

/**
 * Carries the deposit key's return on: a send of it already on record is
 * judged first, and only where none landed and none can any more is the key's
 * balance paid back again. When it landed, its record and the deposit's close
 * once every send of both is final.
 */
export async function sendKeyReturn(
  env: TransferEnv,
  returnId: string,
  depositId: string,
  answer: string | undefined,
  /** Whether the deposit sponsor pays for the return, which then needs no SOL in the key. */
  sponsored = false,
): Promise<WithdrawOutcome> {
  const record = await recordNamed(env, returnId);
  const settled = await reconciled(env, returnId, record?.sends ?? [], answer);
  if ("status" in settled) return settled;
  let landed = settled.landed;
  if (!landed) {
    const key = env.depositKey.publicKey;
    const held = await readTokenBalance(env.solana, depositKeyAccount(key, env.mint));
    const atoms = record ? BigInt(record.atoms) : held;
    if (held === null || atoms === null || atoms === 0n || held === 0n) {
      return refuse(
        "key-empty",
        "The deposit key holds no USDC on Solana to send back. Nothing was sent.",
      );
    }
    if (held < atoms) {
      return refuse(
        "key-short",
        `The deposit key holds ${atomsText(held, env.decimals)} USDC on Solana, less than the ${atomsText(atoms, env.decimals)} to send back, so nothing is sent. Contact support with the transfer id ${depositId}.`,
      );
    }
    const short = sponsored ? null : await lacksSolForReturn(env, depositId);
    if (short) return short;
    const sent = sponsored
      ? await sendSponsorReturn(env, { returnId, atoms, held })
      : await sendJournaled(env, {
          id: returnId,
          kind: "withdraw",
          step: "return",
          atoms,
          instructions: returnKeyInstructions({
            owner: env.owner,
            key,
            mint: env.mint,
            decimals: env.decimals,
            atoms,
          }),
          shape: { kind: "key-return", atoms, key, decimals: env.decimals },
          leg: "return",
          before: held,
          moved: atoms,
        });
    if ("status" in sent) return sent;
    const after = await reconciled(
      env,
      returnId,
      (await recordNamed(env, returnId))?.sends ?? [],
      answer,
    );
    if ("status" in after) return after;
    if (!after.landed) {
      return refuse(
        "send-failed",
        "The payment back to the wallet did not land and cannot any more. Your USDC is still in the deposit key. Try again.",
      );
    }
    landed = after.landed;
  }
  await finishAllWhenFinal(env, [returnId, depositId]);
  return {
    status: "done",
    id: returnId,
    atoms: BigInt(landed.moved),
    signature: landed.signature,
  };
}
