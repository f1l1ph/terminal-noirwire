import { describe, expect, it } from "vitest";
import { envOwnerAuth, ownerAuthResolved, readOwnerAuth } from "@/lib/trading/ownerAuthRead";
import { deposit } from "@/lib/transfer/deposit";
import { makeWorld } from "./transferWorld";

describe("the deployment's owner auth read", () => {
  it("gives the answer when the read succeeds", async () => {
    expect(await readOwnerAuth(async () => "message")).toBe("message");
    expect(await readOwnerAuth(async () => "transaction")).toBe("transaction");
  });

  it("gives unknown, never transaction, when the read fails or answers something else", async () => {
    expect(await readOwnerAuth(() => Promise.reject(new Error("metadata endpoint down")))).toBe(
      "unknown",
    );
    expect(await readOwnerAuth((async () => "signature") as never)).toBe("unknown");
    expect(ownerAuthResolved("unknown")).toBe(false);
    expect(ownerAuthResolved(null)).toBe(false);
    expect(ownerAuthResolved("transaction")).toBe(true);
  });

  it("makes an env under an answer it was given, and none for loading or unknown", () => {
    expect(envOwnerAuth("transaction")).toBe("transaction");
    expect(envOwnerAuth("message")).toBe("message");
    expect(() => envOwnerAuth(null)).toThrow(/Still loading/);
    expect(() => envOwnerAuth("unknown")).toThrow(/could not be read/);
  });

  it("lets a read of an existing record go on under the conservative answer, never the gasless one", () => {
    expect(envOwnerAuth("unknown", true)).toBe("message");
    expect(envOwnerAuth(null, true)).toBe("message");
  });

  it("with a read that rejects, never reaches the fee service or the wallet from the funds section's env to a deposit", async () => {
    const world = makeWorld();
    const answer = await readOwnerAuth(() => Promise.reject(new Error("down")));
    let outcome: unknown = null;
    try {
      envOwnerAuth(answer);
      outcome = await deposit(world.env, { amount: "2.5" });
    } catch {
      outcome = "no env was made";
    }
    expect(outcome).toBe("no env was made");
    expect(world.payments.deposits).toBe(0);
    expect(world.payments.withdrawals).toBe(0);
    expect(world.signed).toEqual([]);
    expect(world.events).toEqual([]);
  });

  it("under a message answer, a deposit started on the env still takes the gasless route", async () => {
    const world = makeWorld({ withdrawByKey: async () => ({ kind: "withdrawn" }) });
    world.solana.script({ fate: "land", effect: world.sponsoredDepositEffect(2_500_000n) });
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(2_500_000n) });
    await deposit(world.env, { amount: "2.5" });
    expect(world.payments.deposits).toBe(1);
  });
});
