import { PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { HOME_PAGES_ON, InstructionsV4 } from "@noirwire/orderbook";
import {
  NEXT_GATE,
  nextDepositInstruction,
  nextPagesOf,
  nextWithdrawInstruction,
} from "@/lib/rollup/sdkNext";
import { deposit } from "@/lib/transfer/deposit";
import { depositKeyAccount } from "@/lib/transfer/depositKey";
import { signableRefusal, type ShapeContext } from "@/lib/transfer/guard";
import { nextTransferLayoutOf, type NextTransferLayout } from "@/lib/transfer/nextLayout";
import {
  keyDepositInstruction,
  walletAccount,
  withdrawInstruction,
} from "@/lib/transfer/operation";
import { outcomeLine } from "@/lib/transfer/outcomeCopy";
import { withdraw } from "@/lib/transfer/withdraw";
import { RELAY_FEE, USDC, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";
const MARKETS = [0, 1];

const LAYOUT: NextTransferLayout = {
  pages: { riskPages: [0, 1], poolPages: undefined, principal: true, woundDown: [] },
  profitWaitSeconds: 3_600,
  settledAt: [0n, 1_700_000_000n],
};

const sameInstruction = (a: TransactionInstruction, b: TransactionInstruction) =>
  a.programId.equals(b.programId) &&
  Buffer.from(a.data).equals(Buffer.from(b.data)) &&
  a.keys.length === b.keys.length &&
  a.keys.every(
    (key, at) =>
      key.pubkey.equals(b.keys[at].pubkey) &&
      key.isSigner === b.keys[at].isSigner &&
      key.isWritable === b.keys[at].isWritable,
  );

const nextKeyDeposit = (world: World, atoms = ATOMS) =>
  nextDepositInstruction(
    world.pins.programId,
    world.depositKey.publicKey,
    depositKeyAccount(world.depositKey.publicKey, world.pins.mint),
    world.token,
    world.keypair.publicKey,
    atoms,
    LAYOUT.pages.principal,
  );

const nextSeatWithdraw = (world: World, atoms = ATOMS) =>
  nextWithdrawInstruction(
    world.pins.programId,
    world.keypair.publicKey,
    walletAccount(world.env),
    world.token,
    atoms,
    LAYOUT.pages,
  );

const txOf = (payer: PublicKey, instructions: TransactionInstruction[]) =>
  new Transaction({
    feePayer: payer,
    blockhash: PublicKey.default.toBase58(),
    lastValidBlockHeight: 1,
  }).add(...instructions);

const contextOf = (world: World, next?: NextTransferLayout): ShapeContext => ({
  pins: world.pins,
  owner: world.keypair.publicKey,
  token: world.token,
  ...(next ? { next: next.pages } : {}),
});

/** Whether `sent`, read back from the wire where the fee payer is writable, is `built`: the same program, data and accounts in order. */
const sentAs = (sent: TransactionInstruction, built: TransactionInstruction) =>
  sent.programId.equals(built.programId) &&
  Buffer.from(sent.data).equals(Buffer.from(built.data)) &&
  sent.keys.map((key) => key.pubkey.toBase58()).join() ===
    built.keys.map((key) => key.pubkey.toBase58()).join();

/** The order book instructions among the transactions `raw` holds, in the order sent. */
const programCalls = (world: World, raw: Uint8Array[]) =>
  raw.flatMap((bytes) =>
    Transaction.from(bytes).instructions.filter((each) =>
      each.programId.equals(world.pins.programId),
    ),
  );

describe("whether a transfer moves the seat's principal", () => {
  const root = (homePages: number, gates: number) => ({ perpMask: 1n, homePages, gates });

  it("names the principal once the pool is on, whatever the profit wait says", () => {
    expect(nextPagesOf(root(HOME_PAGES_ON, 0), []).principal).toBe(true);
    expect(nextPagesOf(root(HOME_PAGES_ON, NEXT_GATE.profitWait), []).principal).toBe(true);
  });

  it("names no principal while the pool is off, even with the profit wait on", () => {
    expect(nextPagesOf(root(0, NEXT_GATE.profitWait), []).principal).toBe(false);
    expect(nextPagesOf(root(0, 0), []).principal).toBe(false);
  });
});

describe("what a transfer names on the next layout", () => {
  it("takes the pages and the profit wait from the root record and each market's last unsettled time from its risk row", () => {
    const root = {
      gates: 0,
      pages: { riskPages: [0], perps: [0], poolPages: [0, 1], withExt: [3], principal: true },
      profitWaitSeconds: 600,
    };
    const rows = new Map([
      [0, { settledAt: 0n }],
      [9, { settledAt: 1_700_000_100n }],
    ]);
    expect(nextTransferLayoutOf(root, { rows, exts: new Map() }, null)).toEqual({
      pages: { riskPages: [0], poolPages: [0, 1], principal: true, woundDown: [] },
      profitWaitSeconds: 600,
      settledAt: [0n, 1_700_000_100n],
    });
  });

  it("names the markets being closed that the seat holds, while the exchange states sessions", () => {
    const closing = (price: bigint) => ({ windDown: { price, shortLots: 0n } });
    const exts = new Map([
      [3, closing(7_000n)],
      [4, closing(0n)],
      [5, closing(9_000n)],
    ]);
    const root = (gates: number) => ({
      gates,
      pages: {
        riskPages: [0],
        perps: [0],
        poolPages: undefined,
        withExt: [3, 4, 5],
        principal: false,
      },
      profitWaitSeconds: 0,
    });
    const state = { rows: new Map(), exts };
    const seat = { held: [3, 4], unlisted: false };
    expect(nextTransferLayoutOf(root(NEXT_GATE.sessions), state, seat).pages.woundDown).toEqual([
      3,
    ]);
    expect(nextTransferLayoutOf(root(NEXT_GATE.sessions), state, null).pages.woundDown).toEqual([
      3, 5,
    ]);
    expect(nextTransferLayoutOf(root(0), state, seat).pages.woundDown).toEqual([]);
  });
});

describe("the collateral transfers on the next layout", () => {
  it("credits the seat from the deposit key with the next layout's deposit, which moves the principal", () => {
    const world = makeWorld({ next: LAYOUT });
    expect(sameInstruction(keyDepositInstruction(world.env, ATOMS), nextKeyDeposit(world))).toBe(
      true,
    );
  });

  it("withdraws with the next layout's call, naming its risk pages rather than the market list", () => {
    const world = makeWorld({ next: LAYOUT });
    expect(
      sameInstruction(withdrawInstruction(world.env, ATOMS, MARKETS), nextSeatWithdraw(world)),
    ).toBe(true);
  });

  it("names the markets being closed that the seat holds, read only and last, so each is valued at its settlement price", () => {
    const closing: NextTransferLayout = {
      ...LAYOUT,
      pages: { ...LAYOUT.pages, woundDown: [2, 5] },
    };
    const world = makeWorld({ next: closing });
    const built = withdrawInstruction(world.env, ATOMS, MARKETS);
    const expected = new InstructionsV4(world.pins.programId).withdraw(
      world.keypair.publicKey,
      walletAccount(world.env),
      world.token,
      { collateral: true },
      ATOMS,
      closing.pages.riskPages,
      closing.pages.poolPages,
      closing.pages.principal,
      [2, 5],
    );
    expect(sameInstruction(built, expected)).toBe(true);
    expect(built.keys.length).toBe(nextSeatWithdraw(world).keys.length + 2);
    expect(built.keys.slice(-2).every((key) => !key.isWritable && !key.isSigner)).toBe(true);
  });

  it("keeps the current layout's calls while the exchange runs it", () => {
    const world = makeWorld();
    expect(sameInstruction(keyDepositInstruction(world.env, ATOMS), nextKeyDeposit(world))).toBe(
      false,
    );
    expect(
      sameInstruction(withdrawInstruction(world.env, ATOMS, MARKETS), nextSeatWithdraw(world)),
    ).toBe(false);
  });
});

describe("what may be signed on the next layout", () => {
  const keyShape = (world: World) =>
    ({ kind: "key-deposit", atoms: ATOMS, key: world.depositKey.publicKey }) as const;
  const seatShape = { kind: "seat-withdraw", atoms: ATOMS, marketIds: MARKETS } as const;

  it("is the next layout's deposit and withdrawal where the context names its pages", async () => {
    const world = makeWorld({ next: LAYOUT });
    const key = world.depositKey.publicKey;
    const context = contextOf(world, LAYOUT);
    expect(
      await signableRefusal(context, txOf(key, [nextKeyDeposit(world)]), keyShape(world)),
    ).toBeNull();
    expect(
      await signableRefusal(
        context,
        txOf(world.keypair.publicKey, [nextSeatWithdraw(world)]),
        seatShape,
      ),
    ).toBeNull();
    expect(
      await signableRefusal(
        context,
        txOf(key, [nextKeyDeposit(world, ATOMS + 1n)]),
        keyShape(world),
      ),
    ).toMatch(/not the expected key-deposit/);
  });

  it("is never the current layout's call there, nor the next layout's where no pages are named", async () => {
    const current = makeWorld();
    const key = current.depositKey.publicKey;
    expect(
      await signableRefusal(
        contextOf(current, LAYOUT),
        txOf(key, [keyDepositInstruction(current.env, ATOMS)]),
        keyShape(current),
      ),
    ).toMatch(/not the expected key-deposit/);
    expect(
      await signableRefusal(
        contextOf(current),
        txOf(current.keypair.publicKey, [nextSeatWithdraw(current)]),
        seatShape,
      ),
    ).toMatch(/not the expected seat-withdraw/);
  });
});

describe("a deposit on the next layout", () => {
  const funded = () => {
    const world = makeWorld({ next: LAYOUT });
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS) },
    );
    return world;
  };

  it("credits the account through the next layout's deposit", async () => {
    const world = funded();
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    const calls = programCalls(world, world.rollup.rawSent);
    expect(calls).toHaveLength(1);
    expect(sentAs(calls[0], nextKeyDeposit(world))).toBe(true);
  });

  it("says why in plain words when the exchange has deposits into accounts switched off", async () => {
    const world = funded();
    world.rollup.script({ fate: "fail", code: 6194 });
    const stranded = await deposit(world.env, { amount: AMOUNT });
    expect(stranded).toMatchObject({ status: "stranded" });
    const line = outcomeLine("deposit", stranded, 6).text;
    expect(line).toMatch(/takes no deposits into accounts right now/);
    expect(line).toMatch(/deposit key/);
  });
});

describe("a withdrawal on the next layout", () => {
  it("takes the collateral out through the next layout's withdrawal", async () => {
    const world = makeWorld({ next: LAYOUT });
    world.delegate(0n);
    world.fund({ onSolana: RELAY_FEE });
    world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    expect(await withdraw(world.env, { amount: AMOUNT, freeCollateral: 5n * USDC })).toMatchObject({
      status: "done",
    });
    const calls = programCalls(world, world.rollup.rawSent);
    expect(calls).toHaveLength(1);
    expect(sentAs(calls[0], nextSeatWithdraw(world))).toBe(true);
  });
});
