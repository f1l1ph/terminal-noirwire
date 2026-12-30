import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { deposit, recoverDepositKey } from "@/lib/transfer/deposit";
import { outcomeLine } from "@/lib/transfer/outcomeCopy";
import { withdraw } from "@/lib/transfer/withdraw";
import { RELAY_FEE, USDC, beginThroughKey, makeWorld } from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";
const otherValidator = () => Keypair.generate().publicKey;

describe("a deposit and the wallet's own balance account", () => {
  it("is refused before anything is asked or sent when the balance is held by another validator", async () => {
    const world = makeWorld();
    world.delegate(0n, otherValidator());
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "wallet-balance-elsewhere" });
    expect(world.depositSponsor.sponsorCalls).toBe(0);
    expect(world.events).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("says in plain words why, and to use another wallet", async () => {
    const world = makeWorld();
    world.delegate(0n, otherValidator());
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcomeLine("deposit", outcome, 6).text).toBe(
      "This wallet's USDC balance is tied to another network, so money sent here could not be paid back to it. Nothing was sent, so please use another wallet.",
    );
  });

  it("goes through when the wallet has no balance account yet", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
  });

  it("goes through when the balance is delegated to this rollup", async () => {
    const world = makeWorld();
    world.delegate(0n);
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
  });

  it("does not put a balance left in the deposit key into the account when the wallet's is held elsewhere", async () => {
    const world = makeWorld();
    world.delegateKey(ATOMS);
    world.delegate(0n, otherValidator());
    expect(await recoverDepositKey(world.env)).toMatchObject({
      status: "refused",
      reason: "wallet-balance-elsewhere",
    });
    expect(world.rollup.sent).toEqual([]);
  });

  it("does not finish a begun deposit into the account, and points to the return, when the balance went elsewhere", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    const started = await beginThroughKey(world.env, ATOMS);
    if ("status" in started) throw new Error("the deposit did not begin");
    world.delegate(0n, otherValidator());
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "wallet-balance-elsewhere",
      inKey: true,
    });
    expect(world.rollup.sent).toEqual([]);
    expect(outcomeLine("deposit", outcome, 6).text).toContain("Return to wallet");
  });
});

describe("a withdrawal and a balance account that is already delegated to this rollup", () => {
  it("makes and delegates nothing", async () => {
    const world = makeWorld();
    world.fund({ onSolana: RELAY_FEE, inRollup: 0n, inCustody: 10n * USDC });
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
    const outcome = await withdraw(world.env, { amount: AMOUNT, freeCollateral: 5n * USDC });
    expect(outcome).toMatchObject({ status: "done" });
    expect(world.solana.sent).toHaveLength(1);
  });
});
