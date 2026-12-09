import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { permissionPdaFromAccount } from "@magicblock-labs/ephemeral-rollups-sdk";
import { deposit } from "@/lib/transfer/deposit";
import { depositKeyBalance } from "@/lib/transfer/depositKey";
import { keyBalanceIsPrivate, keyIsRetirable, nextKeyIfRetirable } from "@/lib/transfer/keyPrivacy";
import { PaymentsError } from "@/lib/transfer/payments";
import { returnToWallet } from "@/lib/transfer/returnToWallet";
import { RELAY_FEE, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";

/** Gives the deposit key's balance the permission account a private balance has on Solana. */
const makePrivate = (world: World) =>
  world.solana.setToken(
    permissionPdaFromAccount(depositKeyBalance(world.depositKey.publicKey, world.pins.mint)),
    0n,
  );

const signs = (world: World) => world.events.filter((event) => event === "sign").length;

describe("a deposit key whose balance is private", () => {
  it("is told from a public one by the permission account on Solana", async () => {
    const world = makeWorld();
    const key = world.depositKey.publicKey;
    expect(await keyBalanceIsPrivate(world.solana, key, world.pins.mint)).toBe(false);
    makePrivate(world);
    expect(await keyBalanceIsPrivate(world.solana, key, world.pins.mint)).toBe(true);
  });

  it("refuses a new deposit before the wallet is asked or anything is sent", async () => {
    const world = makeWorld();
    makePrivate(world);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "key-balance-private" });
    expect((outcome as { message: string }).message).toMatch(/Return to wallet/);
    expect(signs(world)).toBe(0);
    expect(world.solana.sent).toHaveLength(0);
    expect(world.payments.deposits).toBe(0);
    expect(world.record()).toBeUndefined();
  });

  it("refuses the retry of a kept record instead of sending the order book deposit", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS), commitment: "confirmed" },
      { fate: "land", effect: world.keyRelayEffect(ATOMS), commitment: "confirmed" },
    );
    world.rollup.script({ fate: "fail", code: 6150 });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "stranded" });
    const record = world.record()!;
    const sentBefore = world.rollup.sent.length;
    const signsBefore = signs(world);
    makePrivate(world);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    const outcome = await deposit(world.env, {
      amount: AMOUNT,
      intent: { kind: "resume", id: record.id, atoms: record.atoms },
    });
    expect(outcome).toMatchObject({ status: "refused", reason: "key-balance-private" });
    expect(world.rollup.sent).toHaveLength(sentBefore);
    expect(signs(world)).toBe(signsBefore);
  });

  it("can still be returned to the wallet", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.sponsorFundEffect(ATOMS) });
    world.payments.failWith = new PaymentsError("UNREACHABLE", "The fee service is not answering.");
    await deposit(world.env, { amount: AMOUNT });
    const record = world.record()!;
    makePrivate(world);
    world.solana.script({
      fate: "land",
      effect: () => {
        world.solana.setToken(world.keyAccount, 0n);
        world.solana.setToken(world.wallet, world.solana.token(world.wallet) + ATOMS + RELAY_FEE);
      },
    });
    const outcome = await returnToWallet(world.env, {
      intent: { id: record.id, atoms: record.atoms },
    });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS + RELAY_FEE });
  });
});

describe("leaving a private deposit key behind", () => {
  const rotate = async () => Keypair.generate();

  it("happens only once the key is private and holds nothing anywhere", async () => {
    const world = makeWorld();
    expect(await keyIsRetirable(world.env)).toBe(false);
    makePrivate(world);
    world.rollup.setToken(world.keyAccount, 0n);
    expect(await keyIsRetirable(world.env)).toBe(true);
    expect(await nextKeyIfRetirable(world.env, rotate)).not.toBeNull();
  });

  it("does not happen while the rollup shows no balance for the key", async () => {
    const world = makeWorld();
    makePrivate(world);
    expect(await keyIsRetirable(world.env)).toBe(false);
  });

  it("does not happen while the key holds USDC on Solana", async () => {
    const world = makeWorld();
    makePrivate(world);
    world.solana.setToken(world.keyAccount, 1n);
    expect(await keyIsRetirable(world.env)).toBe(false);
    expect(await nextKeyIfRetirable(world.env, rotate)).toBeNull();
  });

  it("does not happen while the key holds USDC in the rollup", async () => {
    const world = makeWorld();
    makePrivate(world);
    world.rollup.setToken(world.keyAccount, 1n);
    expect(await keyIsRetirable(world.env)).toBe(false);
  });

  it("does not happen while an unfinished record names the key", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.sponsorFundEffect(ATOMS) });
    world.payments.failWith = new PaymentsError("UNREACHABLE", "The fee service is not answering.");
    await deposit(world.env, { amount: AMOUNT });
    expect(world.record()?.depositKey).toBe(world.depositKey.publicKey.toBase58());
    makePrivate(world);
    world.solana.setToken(world.keyAccount, 0n);
    expect(await keyIsRetirable(world.env)).toBe(false);
  });

  it("does not happen when a read fails", async () => {
    const world = makeWorld();
    makePrivate(world);
    world.env.depositRollup = async () => {
      throw new Error("rollup down");
    };
    expect(await keyIsRetirable(world.env)).toBe(false);
  });
});
