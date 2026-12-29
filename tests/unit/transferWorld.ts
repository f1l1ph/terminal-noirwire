import {
  DELEGATION_PROGRAM_ID,
  EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
  delegateSpl,
  deriveShuttleWalletAta,
  deriveTransferQueue,
  delegationRecordPdaFromDelegatedAccount,
  deriveVault,
  withdrawSpl,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { deposit, type DepositInput } from "@/lib/transfer/deposit";
import { shuttleAddress } from "@/lib/transfer/shuttle";
import { fundKeyInstructions } from "@/lib/transfer/depositKey";
import { keyShortfallLamports } from "@/lib/transfer/keyMoveCost";
import type { ComputeCaps } from "@/lib/transfer/computeBudget";
import { readTokenBalance } from "@/lib/transfer/solanaRpc";
import { tokenAtoms } from "@/lib/transfer/verdicts";
import { InstructionsV4, discriminator } from "@noirwire/orderbook";
import {
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  type AccountInfo,
} from "@solana/web3.js";
import { programAddresses } from "@/lib/rollup/sdk";
import type { KeyWithdrawal } from "@/lib/trading/types";
import { depositKeyAccount, depositKeyBalance } from "@/lib/transfer/depositKey";
import type { NextTransferLayout } from "@/lib/transfer/nextLayout";
import {
  createJournal,
  isKeySweep,
  type JournalStorage,
  type OperationRecord,
} from "@/lib/transfer/journal";
import { tryLockOwner, type LockManagerLike } from "@/lib/transfer/lock";
import {
  balanceAccount,
  createTransferEnv,
  keyHeldInRollup,
  sendJournaled,
  sendSponsored,
  walletAccount,
  type TransferEnv,
} from "@/lib/transfer/operation";
import type {
  BuiltTransaction,
  DepositRequest,
  PaymentsApi,
  RelayTerms,
  WithdrawRequest,
} from "@/lib/transfer/payments";
import { PaymentsError } from "@/lib/transfer/payments";
import {
  DepositSponsorError,
  type DepositSponsorApi,
  type DepositTerms,
} from "@/lib/transfer/depositSponsor";
import { relayFeeInstruction } from "@/lib/transfer/sponsored";
import { signatureOf } from "@/lib/transfer/send";
import type { SolanaRpc } from "@/lib/transfer/solanaRpc";
import { associatedTokenAddress } from "@/lib/transfer/tokenAccounts";

export const USDC = 1_000_000n;
/** The relay fee the fake service charges, 0.2 USDC. */
export const RELAY_FEE = 200_000n;

/** The program's instruction 37, as its IDL describes it: instruction 26's accounts and data, then the transfer queue of the mint and validator, and the fee. */
function feeTakingWithdraw(
  withdraw: TransactionInstruction,
  mint: PublicKey,
  validator: PublicKey,
  feeAtoms: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(withdraw.data.length + 8);
  withdraw.data.copy(data);
  data[0] = 37;
  data.writeBigUInt64LE(feeAtoms, withdraw.data.length);
  return new TransactionInstruction({
    programId: withdraw.programId,
    keys: [
      ...withdraw.keys,
      { pubkey: deriveTransferQueue(mint, validator)[0], isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * A fake of the fee-sponsoring service that builds the real transactions with
 * the SDK, the sponsor paying and signing first. A test bends what it hands
 * back with `change` (the instruction list) or `alter` (the whole answer), or
 * makes it fail with `failWith`.
 */
export class FakePayments implements PaymentsApi {
  deposits = 0;
  withdrawals = 0;
  /** The next built transactions' instruction lists are passed through this. */
  change: ((instructions: TransactionInstruction[]) => TransactionInstruction[]) | null = null;
  /** The next answers are passed through this, with the sponsor's key to sign again if it must. */
  alter: ((built: BuiltTransaction, sponsor: Keypair) => BuiltTransaction) | null = null;
  failWith: Error | null = null;
  /** How far the chain a test moved on is ahead of the node's own height, so the blockhash built is as fresh as it. */
  heightOffset = 0;
  /** Leave the sponsor's signature off. */
  unsigned = false;
  /** Use this key as the fee payer and signer instead of the sponsor. */
  impostor: Keypair | null = null;
  /** The last request each method was asked. */
  lastDeposit: DepositRequest | null = null;
  lastWithdraw: WithdrawRequest | null = null;

  constructor(
    readonly sponsor: Keypair,
    private readonly terms: () => RelayTerms,
    private readonly chain: { height: () => number },
  ) {}

  private async build(
    kind: "deposit" | "withdraw",
    request: DepositRequest | WithdrawRequest,
  ): Promise<BuiltTransaction> {
    if (this.failWith) throw this.failWith;
    const { owner, mint, validator, atoms } = request;
    const payer = this.impostor ?? this.sponsor;
    const shuttleId = Math.floor(Math.random() * 2 ** 32);
    const body =
      kind === "deposit"
        ? await delegateSpl(owner, mint, atoms, {
            validator,
            payer: payer.publicKey,
            idempotent: true,
            private: false,
            shuttleId,
          })
        : await withdrawSpl(owner, mint, atoms, {
            validator,
            payer: payer.publicKey,
            idempotent: true,
            initAtasIfMissing:
              kind === "withdraw" && (request as WithdrawRequest).feeBalance === "ephemeral",
            shuttleId,
          });
    const terms = this.terms();
    const ephemeralFee =
      kind === "withdraw" && (request as WithdrawRequest).feeBalance === "ephemeral";
    let instructions = ephemeralFee
      ? body.map((instruction) =>
          instruction.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) && instruction.data[0] === 26
            ? feeTakingWithdraw(instruction, mint, validator, terms.feeAtoms)
            : instruction,
        )
      : [
          relayFeeInstruction(
            associatedTokenAddress(owner, mint),
            terms.feeAccount,
            owner,
            terms.feeAtoms,
          ),
          ...body,
        ];
    if (this.change) instructions = this.change(instructions);
    const blockhash = PublicKey.unique().toBase58();
    const lastValidBlockHeight = this.chain.height() + this.heightOffset + 150;
    const transaction = new Transaction({
      feePayer: payer.publicKey,
      blockhash,
      lastValidBlockHeight,
    }).add(...instructions);
    if (!this.unsigned) transaction.partialSign(payer);
    const raw = transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
    const built: BuiltTransaction = {
      kind,
      version: "legacy",
      transactionBase64: Buffer.from(raw).toString("base64"),
      sendTo: "base",
      recentBlockhash: blockhash,
      lastValidBlockHeight,
      requiredSigners: [payer.publicKey.toBase58(), owner.toBase58()],
      validator: validator.toBase58(),
    };
    return this.alter ? this.alter(built, payer) : built;
  }

  async deposit(request: DepositRequest) {
    this.deposits += 1;
    this.lastDeposit = request;
    return this.build("deposit", request);
  }

  async withdraw(request: WithdrawRequest) {
    this.withdrawals += 1;
    this.lastWithdraw = request;
    return this.build("withdraw", request);
  }
}

export { PaymentsError };

/** The deposit sponsor's fee the fake service asks, 0.1 USDC. */
export const SPONSOR_FEE = 100_000n;
/** The one-time account setup fee the fake service asks, 0.4 USDC. */
export const RENT_FEE = 400_000n;

/**
 * A fake of the deposit service: it signs what it is given as the sponsor and
 * hands it back unsent, as the real one does. A test bends its answer with
 * `tamper` or makes it fail with `failWith`.
 */
export class FakeDepositSponsor implements DepositSponsorApi {
  termsCalls = 0;
  sponsorCalls = 0;
  returnCalls = 0;
  /** Every transaction handed to it, as parsed from what the terminal posted. */
  posted: Transaction[] = [];
  feeAtoms = SPONSOR_FEE;
  rentFeeAtoms = RENT_FEE;
  minAtoms = 1_000_000n;
  maxComputeUnits = 50_000;
  maxMicroLamportsPerCu = 50_000;
  failWith: DepositSponsorError | null = null;
  /** The answer's transaction is passed through this before it is returned. */
  tamper: ((transaction: Transaction) => Transaction) | null = null;
  /** The key it names as the sponsor in its terms, when it is not its own. */
  namedSponsor: PublicKey | null = null;
  /** It signs what it is given and then never answers: the transaction may be sent behind the terminal's back. */
  neverAnswers = false;

  constructor(readonly signer: Keypair) {}

  async terms(): Promise<DepositTerms> {
    this.termsCalls += 1;
    if (this.failWith) throw this.failWith;
    return {
      sponsor: this.namedSponsor ?? this.signer.publicKey,
      feeAtoms: this.feeAtoms,
      rentFeeAtoms: this.rentFeeAtoms,
      minAtoms: this.minAtoms,
      maxComputeUnits: this.maxComputeUnits,
      maxMicroLamportsPerCu: this.maxMicroLamportsPerCu,
    };
  }

  private cosign(transactionBase64: string): string {
    if (this.failWith) throw this.failWith;
    this.posted.push(Transaction.from(Buffer.from(transactionBase64, "base64")));
    const transaction = Transaction.from(Buffer.from(transactionBase64, "base64"));
    transaction.partialSign(this.signer);
    if (this.neverAnswers)
      throw new DepositSponsorError("UNREACHABLE", "No answer. Nothing was sent.");
    const answer = this.tamper ? this.tamper(transaction) : transaction;
    return Buffer.from(
      answer.serialize({ requireAllSignatures: false, verifySignatures: false }),
    ).toString("base64");
  }

  async sponsor(_owner: PublicKey, transactionBase64: string) {
    this.sponsorCalls += 1;
    return this.cosign(transactionBase64);
  }

  async sponsorReturn(_owner: PublicKey, _key: PublicKey, transactionBase64: string) {
    this.returnCalls += 1;
    return this.cosign(transactionBase64);
  }
}

/**
 * Begins a deposit the way the deposit-key route did, which new deposits no
 * longer take but whose records can still be in flight: the wallet's one
 * signature pays the key. The key's move and its deposit into the seat then
 * run from `deposit`, which carries the record on.
 */
export async function beginThroughKey(env: TransferEnv, atoms: bigint) {
  const id = env.newId();
  const key = env.depositKey.publicKey;
  const first = !(await env.solana.getAccountInfo(depositKeyBalance(key, env.mint), "confirmed"));
  const vaultMissing = !(await env.solana.getAccountInfo(deriveVault(env.mint)[0], "confirmed"));
  const rollupBefore = first ? 0n : await keyHeldInRollup(env);
  if (rollupBefore === null) throw new Error("the key's balance cannot be read");
  const lamports = await keyShortfallLamports(env.solana, key, {
    first,
    vaultMissing,
    sealed: env.sealed,
  });
  return sendJournaled(env, {
    id,
    kind: "deposit",
    step: "deposit",
    atoms,
    rollupBefore,
    instructions: fundKeyInstructions({
      owner: env.owner,
      key,
      mint: env.mint,
      decimals: env.decimals,
      atoms,
      lamports,
    }),
    shape: { kind: "key-fund", atoms, key, decimals: env.decimals, lamports },
    leg: "fund",
    before: (await readTokenBalance(env.solana, walletAccount(env))) ?? 0n,
    moved: atoms,
  });
}

/**
 * Begins a deposit the way the earlier gasless route did, which new deposits no
 * longer take but whose records can still be in flight: the fee service moves
 * the tokens into the owner's own rollup balance. Whatever follows runs from
 * `deposit`, which carries the record on.
 */
export async function beginOldGasless(env: TransferEnv, atoms: bigint) {
  return sendSponsored(env, {
    id: env.newId(),
    kind: "deposit",
    step: "deposit",
    atoms,
    rollupBefore: 0n,
    request: { kind: "deposit", atoms },
    leg: "sponsored",
    before: (await readTokenBalance(env.solana, walletAccount(env))) ?? 0n,
    moved: atoms,
  });
}

/** `deposit` for a test of the deposit-key route: it begins the record the old way when none is open, then carries it on. */
export async function keyDeposit(env: TransferEnv, input: DepositInput) {
  const owner = env.owner.toBase58();
  const open = (await env.journal.unfinished(owner)).filter((record) => !isKeySweep(record));
  if (input.intent?.kind !== "resume" && open.length === 0) {
    const started = await beginThroughKey(env, tokenAtoms(input.amount, env.decimals));
    if ("status" in started) return started;
    return deposit(env, { ...input, intent: undefined });
  }
  return deposit(env, input);
}

/**
 * The signed bytes of one attempt of an order key's withdrawal: a real
 * transaction, so its signature and blockhash can be read from it. `call`
 * picks the signing key and `blockhashOf` the blockhash (by default its own),
 * so two attempts can share a blockhash or not.
 */
export function signedAttempt(call: number, programId = PublicKey.default, blockhashOf = call) {
  const key = Keypair.fromSeed(new Uint8Array(32).fill(call));
  const transaction = new Transaction({
    feePayer: key.publicKey,
    blockhash: new PublicKey(new Uint8Array(32).fill(blockhashOf)).toBase58(),
    lastValidBlockHeight: 1,
  }).add(
    new TransactionInstruction({
      programId,
      keys: [{ pubkey: key.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.concat([Buffer.from(discriminator("withdraw_by_key")), Buffer.alloc(8)]),
    }),
  );
  transaction.sign(key);
  return transaction.serialize();
}

/** The signed bytes of an order key's withdrawal on the next exchange layout, with the instruction the SDK itself builds. */
export function signedNextAttempt(call: number, programId: PublicKey) {
  const key = Keypair.fromSeed(new Uint8Array(32).fill(call));
  const owner = Keypair.fromSeed(new Uint8Array(32).fill(call + 100)).publicKey;
  const transaction = new Transaction({
    feePayer: key.publicKey,
    blockhash: new PublicKey(new Uint8Array(32).fill(call)).toBase58(),
    lastValidBlockHeight: 1,
  }).add(
    new InstructionsV4(programId).withdrawByKey(
      key.publicKey,
      owner,
      PublicKey.unique(),
      1n,
      PublicKey.unique(),
      { mint: PublicKey.unique(), custodyNonce: 0n },
      { collateral: true },
      1n,
      [0],
    ),
  );
  transaction.sign(key);
  return transaction.serialize();
}

const tokenAccount = (amount: bigint): AccountInfo<Buffer> => {
  const data = Buffer.alloc(165);
  data.writeBigUInt64LE(amount, 64);
  return { data, executable: false, lamports: 2_039_280, owner: PublicKey.unique(), rentEpoch: 0 };
};

/** How a fake node treats the next transaction it is sent. */
export type Fate =
  /** It lands and the node answers. */
  | "land"
  /** It lands but the answer is lost. */
  | "land-lost"
  /** The node takes it and never includes it. */
  | "swallow"
  /** The node runs it and it fails. */
  | "fail";

interface Plan {
  fate: Fate;
  /** The program error a failing transaction carries; the deposit cap's by default. */
  code?: number;
  effect?: () => void;
  /** How far the node has taken it when it lands; finalized unless said. */
  commitment?: "confirmed" | "finalized";
}

/** A transaction in a fake node's history: the accounts and programs it names and the token balances it changed. */
export interface HistoryEntry {
  signature: string;
  err?: unknown;
  keys: PublicKey[];
  programs: PublicKey[];
  /** The message bytes of the transaction, when a test compares them. */
  message?: Uint8Array;
  /** The slot it landed in; by default far in the future, so it is never older than a search's start. */
  slot?: number;
  /** The node lists it but cannot give its body. */
  unreadable?: true;
  /** The accounts that are writable in it; by default every key. */
  writable?: PublicKey[];
  /** The accounts each instruction names, in order; by default each program is run with no accounts. */
  instructions?: Array<{ program: PublicKey; accounts: PublicKey[] }>;
  changes: Array<{
    account: PublicKey;
    owner: string;
    mint: string;
    before: bigint;
    after: bigint;
  }>;
}

export class FakeRpc implements SolanaRpc {
  accounts = new Map<string, AccountInfo<Buffer>>();
  statuses = new Map<string, { err: unknown; confirmationStatus?: string } | null>();
  height = 1_000;
  lamports = 1_000_000_000;
  sent: string[] = [];
  rawSent: Uint8Array[] = [];
  simulations = 0;
  simulateAnswers: unknown[] = [];
  private plans: Plan[] = [];

  constructor(
    private readonly name: string,
    private readonly events: string[],
  ) {}

  script(...plans: Plan[]) {
    this.plans.push(...plans);
  }

  /** The node takes every transaction it is sent from now on, rebroadcasts included, and never includes any. */
  swallowAll() {
    this.plans.push(...Array.from({ length: 200 }, () => ({ fate: "swallow" as const })));
  }

  /** Forgets the sends still scripted, such as the swallows left over once a send and its rebroadcasts were taken. */
  clearPlans() {
    this.plans = [];
  }

  setToken(address: PublicKey, amount: bigint) {
    this.accounts.set(address.toBase58(), tokenAccount(amount));
  }

  token(address: PublicKey): bigint {
    const info = this.accounts.get(address.toBase58());
    return info ? info.data.readBigUInt64LE(64) : 0n;
  }

  /** The slot the node's status replies are current to; its height unless a test sets it. */
  statusSlot: number | undefined;

  async getSignatureStatus(signature: string) {
    return {
      context: { slot: this.statusSlot ?? this.height },
      value: this.statuses.get(signature) ?? null,
    };
  }

  async getSlot() {
    return this.height;
  }

  /** Blockhashes the node no longer accepts. */
  expiredBlockhashes = new Set<string>();
  private everyBlockhashExpired = false;

  /** Every blockhash a transaction was signed with so far has expired. */
  expireAllBlockhashes() {
    this.everyBlockhashExpired = true;
  }

  async isBlockhashValid(blockhash: string) {
    return { value: !this.everyBlockhashExpired && !this.expiredBlockhashes.has(blockhash) };
  }

  async getSignatureStatuses(signatures: string[]) {
    return { value: signatures.map((s) => this.statuses.get(s) ?? null) };
  }

  async getBlockHeight() {
    return this.height;
  }

  async getLatestBlockhash() {
    return { blockhash: PublicKey.unique().toBase58(), lastValidBlockHeight: this.height + 150 };
  }

  async getAccountInfo(address: PublicKey) {
    return this.accounts.get(address.toBase58()) ?? null;
  }

  /** The SOL of the accounts a test named; every other account holds `lamports`. */
  lamportsOf = new Map<string, number>();

  async getBalance(address?: PublicKey) {
    return (address && this.lamportsOf.get(address.toBase58())) ?? this.lamports;
  }

  /** The cluster's rent exemption: two years at 3,480 lamports per byte, with 128 bytes of account overhead. */
  async getMinimumBalanceForRentExemption(dataLength: number) {
    return (128 + dataLength) * 3_480 * 2;
  }

  async sendRawTransaction(
    raw: Uint8Array,
    _options?: { skipPreflight?: boolean; preflightCommitment?: "confirmed" },
  ) {
    const signature = signatureOf(raw);
    this.events.push(`broadcast:${this.name}`);
    this.sent.push(signature);
    this.rawSent.push(raw);
    const plan = this.plans.shift() ?? { fate: "land" };
    if (plan.fate === "land" || plan.fate === "land-lost") {
      plan.effect?.();
      this.statuses.set(signature, {
        err: null,
        confirmationStatus: plan.commitment ?? "finalized",
      });
    } else if (plan.fate === "fail") {
      this.statuses.set(signature, {
        err: { InstructionError: [0, { Custom: plan.code ?? 6150 }] },
        confirmationStatus: "finalized",
      });
    }
    if (plan.fate === "land-lost") throw new Error("socket closed");
    return signature;
  }

  /** What the node says the transaction consumed; absent unless a test sets it. */
  unitsConsumed: number | undefined;
  /** The account data bytes the node says the transaction loaded; absent unless a test sets it. */
  loadedAccountsDataSize: number | undefined;
  /** The recent fees the node reports; an Error makes the read fail. */
  recentFees: number[] | Error = [];
  /** The accounts the last fee read asked about. */
  feeAccounts: PublicKey[] = [];
  /** The transactions simulated, to read the budget they carried. */
  simulated: Transaction[] = [];

  async simulateTransaction(transaction: Transaction) {
    this.simulations += 1;
    this.simulated.push(transaction);
    const err = this.simulateAnswers.shift() ?? null;
    return {
      value: {
        err,
        logs: null,
        unitsConsumed: this.unitsConsumed,
        loadedAccountsDataSize: this.loadedAccountsDataSize,
      },
    };
  }

  /** The transactions each account has been in, newest first, as a test records them, with the token balances each changed. */
  history = new Map<string, HistoryEntry[]>();
  /** How many pages of history and transactions were read, for a test that checks how far a look went. */
  historyReads = { pages: 0, transactions: 0 };
  /** Makes the history unreadable. */
  historyFails = false;

  /** Records a transaction that touched `address`; the newest is recorded last. */
  touch(address: PublicKey, entry: HistoryEntry) {
    const key = address.toBase58();
    this.history.set(key, [entry, ...(this.history.get(key) ?? [])]);
  }

  /** The commitments the history was asked at, in order. */
  historyCommitments: string[] = [];

  async getSignaturesForAddress(
    address: PublicKey,
    options: { limit: number; before?: string },
    commitment: "confirmed" | "finalized" = "confirmed",
  ) {
    this.historyCommitments.push(commitment);
    if (this.historyFails) throw new Error("history unavailable");
    this.historyReads.pages += 1;
    const all = this.history.get(address.toBase58()) ?? [];
    const known = options.before
      ? all.findIndex((entry) => entry.signature === options.before)
      : -1;
    if (options.before && known === -1) throw new Error("before signature not found");
    const start = known + 1;
    return all.slice(start, start + options.limit).map(({ signature, err, slot }) => ({
      signature,
      err: err ?? null,
      slot: slot ?? Number.MAX_SAFE_INTEGER,
    }));
  }

  async getTransaction(signature: string) {
    this.historyReads.transactions += 1;
    for (const entries of this.history.values()) {
      const found = entries.find((entry) => entry.signature === signature);
      if (!found) continue;
      if (found.unreadable) return null;
      const keys = [...found.keys, ...found.programs];
      const index = (key: PublicKey) => keys.findIndex((candidate) => candidate.equals(key));
      const balances = (pick: "before" | "after") =>
        found.changes.map((change) => ({
          accountIndex: index(change.account),
          mint: change.mint,
          owner: change.owner,
          uiTokenAmount: { amount: change[pick].toString() },
        }));
      return {
        transaction: {
          message: {
            getAccountKeys: () => ({ keySegments: () => [keys] }),
            serialize: () => found.message ?? new Uint8Array(),
            isAccountWritable: (at: number) =>
              found.writable === undefined || found.writable.some((key) => key.equals(keys[at])),
            compiledInstructions: (
              found.instructions ??
              found.programs.map((program) => ({ program, accounts: [] as PublicKey[] }))
            ).map((instruction) => ({
              programIdIndex: index(instruction.program),
              accountKeyIndexes: instruction.accounts.map(index),
            })),
          },
        },
        meta: {
          err: found.err ?? null,
          preTokenBalances: balances("before"),
          postTokenBalances: balances("after"),
        },
      };
    }
    return null;
  }

  async getRecentPrioritizationFees(config?: { lockedWritableAccounts?: PublicKey[] }) {
    this.feeAccounts = config?.lockedWritableAccounts ?? [];
    if (this.recentFees instanceof Error) throw this.recentFees;
    return this.recentFees.map((prioritizationFee, slot) => ({ slot, prioritizationFee }));
  }
}

export const staleMark = { InstructionError: [0, { Custom: 6038 }] };

export function memoryStorage() {
  const rows = new Map<string, OperationRecord>();
  const storage: JournalStorage = {
    async update(owner, id, mutate) {
      const key = `${owner}/${id}`;
      const next = mutate(rows.get(key));
      if (next === null) rows.delete(key);
      else rows.set(key, next);
    },
    async list(owner) {
      return [...rows.entries()].filter(([key]) => key.startsWith(`${owner}/`)).map(([, v]) => v);
    },
  };
  return { storage, rows };
}

/** One browser's lock manager: a name held by one request is refused to the next. */
export function browserLocks(): LockManagerLike {
  const held = new Set<string>();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({});
      } finally {
        held.delete(name);
      }
    },
  };
}

export function makeWorld(
  options: {
    withdrawByKey?: (
      atoms: bigint,
      onSigned?: (raw: Uint8Array) => Promise<void>,
    ) => Promise<KeyWithdrawal>;
    /** The exchange runs the next layout, as read when the env was made. */
    next?: NextTransferLayout;
  } = {},
) {
  const events: string[] = [];
  const keyed = options.withdrawByKey;
  const keypair = Keypair.generate();
  const depositKey = Keypair.generate();
  const clock = {
    t: 1_700_000_000_000,
    now() {
      return this.t;
    },
    async sleep(ms: number) {
      this.t += ms;
    },
  };
  const solana = new FakeRpc("solana", events);
  const rollup = new FakeRpc("rollup", events);
  const { storage, rows } = memoryStorage();
  const real = createJournal(storage, () => clock.t);
  const journal: typeof real = {
    ...real,
    async record(owner, op) {
      await real.record(owner, op);
      events.push("journal:record");
    },
    async recordSeatSend(owner, id, seat) {
      await real.recordSeatSend(owner, id, seat);
      events.push("journal:seat");
    },
  };
  const locks = browserLocks();
  const exchangeState = {
    open: true,
    paused: false,
    /** The collateral a first deposit must bring to take a seat; 0 for no minimum. */
    minSeatDeposit: 0n,
    /** Whether the exchange says the account holds a seat. */
    seated: false,
    /** How many times a withdrawal was about to be built. */
    withdrawBuilds: 0,
    marketIds: [0, 1],
  };
  const pins = {
    programId: PublicKey.unique(),
    mint: PublicKey.unique(),
    validator: PublicKey.unique(),
  };
  const token = { mint: pins.mint, custodyNonce: 7n };
  const custody = programAddresses(pins.programId).custody(token);
  let ids = 0;
  const signed: Transaction[] = [];
  /** The chain each transaction the wallet was asked to sign was named for: absent for a rollup transaction. */
  const chains: Array<string | undefined> = [];
  /** How many signatures each transaction the wallet was asked to sign already carried when it was asked. */
  const presigned: number[] = [];
  /** The most each transaction the wallet was asked to sign may have its compute limit raised to; absent when no cap was named. */
  const unitCaps: Array<number | undefined> = [];
  /** The most each transaction the wallet was asked to sign may have its compute price set to; absent when no cap was named. */
  const priceCaps: Array<number | undefined> = [];
  /** A test makes the wallet do something else with the transaction it is given, such as widen it. */
  const walletBehaviour: {
    replace:
      ((transaction: Transaction, caps?: ComputeCaps) => Transaction | Promise<Transaction>) | null;
  } = { replace: null };
  const sponsor = Keypair.generate();
  const relay: RelayTerms = {
    sponsor: sponsor.publicKey,
    feeAccount: associatedTokenAddress(sponsor.publicKey, pins.mint),
    feeAtoms: RELAY_FEE,
    minAtoms: 500_000n,
    rollupRpcUrl: "https://rollup.test",
  };
  const payments = new FakePayments(sponsor, () => relay, { height: () => solana.height });
  const depositSponsorSigner = Keypair.generate();
  const depositSponsor = new FakeDepositSponsor(depositSponsorSigner);
  const env: TransferEnv = createTransferEnv({
    owner: keypair.publicKey,
    pins,
    payments,
    relay,
    depositSponsor,
    sponsorPin: {
      sponsor: depositSponsorSigner.publicKey,
      maxFeeAtoms: SPONSOR_FEE,
      maxRentFeeAtoms: RENT_FEE,
    },
    decimals: 6,
    sealed: false,
    solana,
    rollup,
    exchange: {
      accountOpen: async () => exchangeState.open,
      confirmSeat: async () => {
        events.push("confirm-seat");
        return exchangeState.seated;
      },
      read: async () => ({
        paused: exchangeState.paused,
        minSeatDeposit: exchangeState.minSeatDeposit,
      }),
      token,
      perpMarketIds: async () => {
        exchangeState.withdrawBuilds += 1;
        return exchangeState.marketIds;
      },
      ...(options.next ? { next: options.next } : {}),
    },
    ownerAuth: keyed ? "message" : "transaction",
    withdrawByKey: keyed
      ? async (atoms, onSigned) => {
          events.push("key-withdraw");
          return keyed(atoms, onSigned);
        }
      : undefined,
    journal,
    lock: (owner) => tryLockOwner(owner, locks),
    depositKey,
    depositRollup: async () => rollup,
    signChecked: async (transaction, chain, caps) => {
      events.push("sign");
      chains.push(chain);
      unitCaps.push(caps?.maxUnits);
      priceCaps.push(caps?.maxMicroLamports);
      presigned.push(transaction.signatures.filter((entry) => entry.signature !== null).length);
      if (walletBehaviour.replace) return walletBehaviour.replace(transaction, caps);
      transaction.partialSign(keypair);
      signed.push(transaction);
      return transaction;
    },
    clock,
    newId: () => `id${(ids += 1)}`,
  });

  const wallet = walletAccount(env);
  const balance = balanceAccount(env);
  const keyAccount = depositKeyAccount(depositKey.publicKey, pins.mint);
  const keyBalance = depositKeyBalance(depositKey.publicKey, pins.mint);
  const delegateTo = (
    account: PublicKey,
    tokens: PublicKey,
    amount: bigint,
    validator: PublicKey,
  ) => {
    solana.accounts.set(account.toBase58(), tokenAccount(0n));
    const data = Buffer.alloc(80);
    validator.toBuffer().copy(data, 8);
    solana.accounts.set(delegationRecordPdaFromDelegatedAccount(account).toBase58(), {
      data,
      executable: false,
      lamports: 1,
      owner: DELEGATION_PROGRAM_ID,
      rentEpoch: 0,
    });
    rollup.setToken(tokens, amount);
  };
  const world = {
    env,
    pins,
    token,
    keypair,
    depositKey,
    /** The deposit key's token account, and its balance account that is delegated to the rollup. */
    keyAccount,
    keyBalance,
    events,
    clock,
    solana,
    rollup,
    rows,
    exchange: exchangeState,
    locks,
    signed,
    chains,
    presigned,
    unitCaps,
    priceCaps,
    wallet,
    custody,
    owner: keypair.publicKey.toBase58(),
    /** The wallet's tokens on Solana, the custody's and the owner's balance in the rollup. */
    fund({
      onSolana = 0n,
      inCustody = 0n,
      inRollup = null,
    }: {
      onSolana?: bigint;
      inCustody?: bigint;
      inRollup?: bigint | null;
    }) {
      solana.setToken(wallet, onSolana);
      rollup.setToken(custody, inCustody);
      if (inRollup !== null) world.delegate(inRollup);
    },
    /** The owner's balance is delegated to the rollup and holds `amount` there. */
    delegate(amount: bigint, validator = env.validator) {
      delegateTo(balance, wallet, amount, validator);
    },
    /** The deposit key's balance is delegated to the rollup and holds `amount` there. */
    delegateKey(amount: bigint, validator = env.validator) {
      delegateTo(keyBalance, keyAccount, amount, validator);
    },
    /** What the wallet's payment to the deposit key does when it lands: the tokens go from the wallet to the key's token account, and the key holds a little SOL, below what is worth sweeping. */
    fundEffect(atoms: bigint) {
      return () => {
        solana.setToken(wallet, solana.token(wallet) - atoms);
        solana.setToken(keyAccount, solana.token(keyAccount) + atoms);
        solana.lamportsOf.set(depositKey.publicKey.toBase58(), 1_000_000);
      };
    },
    /** What the key's move into the rollup does when it lands: its tokens on Solana become its rollup balance. */
    moveEffect(atoms: bigint) {
      return () => {
        solana.setToken(keyAccount, solana.token(keyAccount) - atoms);
        world.delegateKey(rollup.token(keyAccount) + atoms);
      };
    },
    /** The next two Solana sends land, the wallet's payment to the key and then the key's move, as far as the node takes each. */
    stagedLanding(atoms: bigint, commitment?: "confirmed" | "finalized") {
      solana.script(
        { fate: "land", effect: world.fundEffect(atoms), commitment },
        { fate: "land", effect: world.moveEffect(atoms), commitment },
      );
    },
    payments,
    sponsor,
    relay,
    walletBehaviour,
    /** What a landed gasless deposit does: the wallet pays the amount and the fee, and the owner's balance in the rollup holds the amount on top of what it held. */
    sponsoredDepositEffect(atoms: bigint, { settled = true }: { settled?: boolean } = {}) {
      return () => {
        solana.setToken(wallet, solana.token(wallet) - atoms - RELAY_FEE);
        if (settled) world.delegate(rollup.token(wallet) + atoms);
        else solana.setToken(world.lastShuttle(), 0n);
      };
    },
    /** The deposit's shuttle finishes: it is closed on Solana and the owner's balance in the rollup holds the amount. */
    settleDeposit(atoms: bigint) {
      solana.accounts.delete(world.lastShuttle().toBase58());
      world.delegate(rollup.token(wallet) + atoms);
    },
    depositSponsor,
    depositSponsorSigner,
    /** What the wallet's one sponsored payment does when it lands: the wallet pays the amount, both fees, and the key's token account holds the amount and the relay fee. */
    sponsorFundEffect(atoms: bigint, { rent = true }: { rent?: boolean } = {}) {
      return () => {
        solana.setToken(
          wallet,
          solana.token(wallet) - atoms - RELAY_FEE - SPONSOR_FEE - (rent ? RENT_FEE : 0n),
        );
        solana.setToken(keyAccount, solana.token(keyAccount) + atoms + RELAY_FEE);
      };
    },
    /** What the key's gasless move does when it lands: it pays the relay fee, and its rollup balance holds the amount once the shuttle has settled. */
    keyRelayEffect(atoms: bigint, { settled = true }: { settled?: boolean } = {}) {
      return () => {
        solana.setToken(keyAccount, solana.token(keyAccount) - atoms - RELAY_FEE);
        if (settled) world.delegateKey(rollup.token(keyAccount) + atoms);
        else solana.setToken(world.lastKeyShuttle(), 0n);
      };
    },
    /** The key's shuttle finishes: it is closed on Solana and the key's balance in the rollup holds the amount. */
    settleKeyRelay(atoms: bigint) {
      solana.accounts.delete(world.lastKeyShuttle().toBase58());
      world.delegateKey(rollup.token(keyAccount) + atoms);
    },
    /** The two Solana sends of a sponsored deposit land, then the key's deposit into the seat. */
    sponsoredDepositLands(atoms: bigint) {
      solana.script(
        { fate: "land", effect: world.sponsorFundEffect(atoms) },
        { fate: "land", effect: world.keyRelayEffect(atoms) },
      );
      rollup.script({ fate: "land", effect: world.depositEffect(atoms) });
    },
    /** The shuttle account of the latest gasless transaction the deposit key sent, as its message names it. */
    lastKeyShuttle(): PublicKey {
      const raw = solana.rawSent[solana.rawSent.length - 1];
      const instruction = Transaction.from(raw).instructions.find(
        (each) =>
          each.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
          ((each.data.length === 45 && (each.data[0] === 24 || each.data[0] === 26)) ||
            (each.data.length === 53 && each.data[0] === 37)),
      );
      if (!instruction) throw new Error("the latest send has no shuttle");
      return shuttleAddress(depositKey.publicKey, pins.mint, instruction.data.readUInt32LE(1));
    },
    /** What the key's gasless withdrawal does when it lands: its rollup balance leaves, and once the shuttle has settled its token account holds the amount less the relay fee. */
    keyWithdrawEffect(atoms: bigint, { settled = true }: { settled?: boolean } = {}) {
      return () => {
        rollup.setToken(keyAccount, rollup.token(keyAccount) - atoms);
        if (settled) solana.setToken(keyAccount, solana.token(keyAccount) + atoms - RELAY_FEE);
        else solana.setToken(world.lastKeyShuttle(), 0n);
      };
    },
    /** The key's withdrawal shuttle finishes: it is closed on Solana and the key's token account holds the amount less the relay fee. */
    settleKeyWithdrawal(atoms: bigint) {
      solana.accounts.delete(world.lastKeyShuttle().toBase58());
      solana.setToken(keyAccount, solana.token(keyAccount) + atoms - RELAY_FEE);
    },
    /** What the sponsored return does when it lands: the key's token account is emptied into the wallet's. */
    sponsorReturnEffect({ rent = false }: { rent?: boolean } = {}) {
      return () => {
        solana.setToken(
          wallet,
          solana.token(wallet) + solana.token(keyAccount) - (rent ? RENT_FEE : 0n),
        );
        solana.setToken(keyAccount, 0n);
      };
    },
    /** The shuttle account of the latest gasless transaction sent, as its message names it. */
    lastShuttle(): PublicKey {
      const raw = solana.rawSent[solana.rawSent.length - 1];
      const instruction = Transaction.from(raw).instructions.find(
        (each) =>
          each.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
          each.data.length === 45 &&
          (each.data[0] === 24 || each.data[0] === 26),
      );
      if (!instruction) throw new Error("the latest send has no shuttle");
      return shuttleAddress(keypair.publicKey, pins.mint, instruction.data.readUInt32LE(1));
    },
    /** What the owner's own collateral deposit does when it lands on the rollup: their balance there goes to the seat. */
    ownerDepositEffect(atoms: bigint) {
      return () => rollup.setToken(wallet, rollup.token(wallet) - atoms);
    },
    /** What a landed gasless withdrawal's base transaction does: the wallet pays the fee and the shuttle is set up. The USDC arrives later, by `arrives`. */
    sponsoredWithdrawEffect(atoms: bigint) {
      return () => {
        solana.setToken(wallet, solana.token(wallet) - RELAY_FEE);
        rollup.setToken(wallet, rollup.token(wallet) - atoms);
        const shuttle = world.lastShuttle();
        solana.setToken(shuttle, 0n);
        solana.touch(shuttle, {
          signature: signatureOf(solana.rawSent[solana.rawSent.length - 1]),
          keys: [shuttle],
          programs: [EPHEMERAL_SPL_TOKEN_PROGRAM_ID],
          changes: [],
        });
      };
    },
    /**
     * The withdrawal's shuttle finishes: it is closed on Solana, and, unless
     * `payout` is false, the transaction that paid the amount to the wallet is
     * among the shuttle's transactions.
     */
    settleWithdrawal(atoms: bigint, { payout = true }: { payout?: boolean } = {}) {
      const shuttle = world.lastShuttle();
      solana.accounts.delete(shuttle.toBase58());
      const before = solana.token(wallet);
      if (payout) {
        solana.setToken(wallet, before + atoms);
        solana.touch(shuttle, world.payoutTransaction(shuttle, atoms, before));
      }
    },
    /** The transaction that settles a withdrawal's shuttle as the program does: the shuttle's wallet token account pays the owner's canonical token account. */
    payoutTransaction(shuttle: PublicKey, atoms: bigint, before = 0n): HistoryEntry {
      const shuttleWallet = deriveShuttleWalletAta(pins.mint, shuttle);
      return {
        signature: `payout-${shuttle.toBase58().slice(0, 6)}`,
        keys: [shuttle, shuttleWallet, wallet],
        programs: [EPHEMERAL_SPL_TOKEN_PROGRAM_ID],
        writable: [shuttle, shuttleWallet, wallet],
        instructions: [
          { program: EPHEMERAL_SPL_TOKEN_PROGRAM_ID, accounts: [shuttle, shuttleWallet, wallet] },
        ],
        changes: [
          {
            account: wallet,
            owner: keypair.publicKey.toBase58(),
            mint: pins.mint.toBase58(),
            before,
            after: before + atoms,
          },
          {
            account: shuttleWallet,
            owner: shuttle.toBase58(),
            mint: pins.mint.toBase58(),
            before: atoms,
            after: 0n,
          },
        ],
      };
    },
    /** What the rollup deposit does when it lands: the deposit key's balance goes to the seat. */
    depositEffect(atoms: bigint) {
      return () => rollup.setToken(keyAccount, rollup.token(keyAccount) - atoms);
    },
    /** What the seat's withdrawal does when it lands. */
    seatEffect(atoms: bigint) {
      return () => rollup.setToken(wallet, rollup.token(wallet) + atoms);
    },
    /** What a gasless withdrawal does once it landed and settled: the wallet pays the fee and receives the amount, which leaves the owner's balance in the rollup. */
    shuttleEffect(atoms: bigint) {
      return () => {
        const held = rollup.token(wallet);
        rollup.setToken(wallet, held > atoms ? held - atoms : 0n);
        solana.setToken(wallet, solana.token(wallet) - RELAY_FEE);
        world.settleWithdrawal(atoms);
      };
    },
    record(): OperationRecord | undefined {
      return [...rows.values()][0];
    },
  };
  world.fund({ onSolana: 100n * USDC, inCustody: 0n });
  solana.lamportsOf.set(depositKey.publicKey.toBase58(), 0);
  return world;
}

export type World = ReturnType<typeof makeWorld>;

/**
 * A deposit begun by an earlier version of the app, which moved the tokens into
 * the owner's own rollup balance and left the owner to sign the collateral step:
 * its move landed, and its collateral step was refused (`fail`, so only the
 * move is on record) or is still unanswered (`swallow`, so it is recorded
 * pending). Its record carries no deposit key.
 */
export async function legacyDeposit(world: World, fate: "fail" | "swallow", atoms: bigint) {
  await world.env.journal.record(world.owner, {
    id: "old",
    kind: "deposit",
    atoms: atoms.toString(),
    step: "deposit",
    rollupBefore: "0",
    sends: [
      {
        signature: "sigA",
        lastValidBlockHeight: world.solana.height + 150,
        status: "finalized",
        before: (100n * USDC).toString(),
        moved: atoms.toString(),
      },
    ],
  });
  world.solana.statuses.set("sigA", { err: null, confirmationStatus: "finalized" });
  world.solana.sent.push("sigA");
  world.solana.setToken(world.wallet, 100n * USDC - atoms);
  world.delegate(atoms);
  if (fate === "swallow") {
    await world.env.journal.recordSeatSend(world.owner, "old", {
      state: "pending",
      at: "t",
      id: "s1",
      before: atoms.toString(),
      signature: "sigR",
      lastValidBlockHeight: world.rollup.height + 150,
    });
    world.rollup.sent.push("sigR");
  }
  world.events.length = 0;
}
