import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { MAINNET_PINS } from "@/lib/rollup/pins";
import { PaymentsError, createPaymentsApi } from "@/lib/transfer/payments";

const owner = PublicKey.unique();
const mint = new PublicKey(MAINNET_PINS.usdcMint);
const validator = new PublicKey(MAINNET_PINS.validator);
const request = { owner, mint, validator, atoms: 2_500_000n };

const built = {
  kind: "deposit",
  version: "legacy",
  transactionBase64: "AAAA",
  sendTo: "base",
  recentBlockhash: "hash",
  lastValidBlockHeight: 10,
  requiredSigners: ["a", "b"],
  validator: validator.toBase58(),
};

const answering = (status: number, body: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
};

describe("the fee service client", () => {
  it("asks for a deposit with exactly the pinned cluster, mint, validator and flags", async () => {
    const { calls, fetcher } = answering(200, built);
    const answer = await createPaymentsApi({ fetch: fetcher }).deposit(request);
    expect(answer).toMatchObject({ kind: "deposit", sendTo: "base", validator: built.validator });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://payments.magicblock.app/v1/spl/deposit");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.credentials).toBe("omit");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      owner: owner.toBase58(),
      cluster: "mainnet-private",
      mint: MAINNET_PINS.usdcMint,
      amount: 2_500_000,
      validator: MAINNET_PINS.validator,
      gasless: true,
      private: false,
      idempotent: true,
      initIfMissing: true,
      initVaultIfMissing: false,
      initAtasIfMissing: false,
    });
  });

  it("asks for a withdrawal whose fee is paid on Solana, with the flags spelled out", async () => {
    const { calls, fetcher } = answering(200, { ...built, kind: "withdraw" });
    await createPaymentsApi({ fetch: fetcher }).withdraw(request);
    expect(calls[0].url).toBe("https://payments.magicblock.app/v1/spl/withdraw");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      owner: owner.toBase58(),
      cluster: "mainnet-private",
      mint: MAINNET_PINS.usdcMint,
      amount: 2_500_000,
      validator: MAINNET_PINS.validator,
      gasless: true,
      feeBalance: "base",
      idempotent: true,
      initIfMissing: true,
      initAtasIfMissing: false,
    });
  });

  it("sends the owner's login token only with a withdrawal whose fee comes out of the rollup", async () => {
    const asked: string[] = [];
    const authorization = async (who: PublicKey) => {
      asked.push(who.toBase58());
      return "owner.token";
    };
    const deposit = answering(200, built);
    await createPaymentsApi({ fetch: deposit.fetcher, authorization }).deposit(request);
    expect(deposit.calls[0].init.headers).not.toHaveProperty("authorization");
    const onSolana = answering(200, { ...built, kind: "withdraw" });
    await createPaymentsApi({ fetch: onSolana.fetcher, authorization }).withdraw(request);
    expect(onSolana.calls[0].init.headers).not.toHaveProperty("authorization");
    expect(asked).toEqual([]);
    const inRollup = answering(200, { ...built, kind: "withdraw" });
    await createPaymentsApi({ fetch: inRollup.fetcher, authorization }).withdraw({
      ...request,
      feeBalance: "ephemeral",
    });
    expect(inRollup.calls[0].init.headers).toMatchObject({ authorization: "Bearer owner.token" });
    expect(asked).toEqual([owner.toBase58()]);
  });

  it("gives every failure as a PaymentsError with plain words and no address", async () => {
    const unreachable = createPaymentsApi({
      fetch: (async () => {
        throw new TypeError("fetch failed https://payments.magicblock.app/secret");
      }) as unknown as typeof fetch,
    });
    const error = await unreachable.deposit(request).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PaymentsError);
    expect((error as PaymentsError).code).toBe("UNREACHABLE");
    expect((error as PaymentsError).message).not.toMatch(/https?:|secret/);
    expect((error as PaymentsError).message).toMatch(/Nothing was sent/);
  });

  it("maps the service's own refusals, hiding server errors behind one plain line", async () => {
    const refused = answering(400, {
      error: { code: "INSUFFICIENT_EPHEMERAL_BALANCE", message: "x" },
    });
    await expect(
      createPaymentsApi({ fetch: refused.fetcher }).withdraw(request),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_EPHEMERAL_BALANCE" });
    const down = answering(503, { error: { code: "SPONSOR_UNAVAILABLE", message: "x" } });
    await expect(createPaymentsApi({ fetch: down.fetcher }).deposit(request)).rejects.toMatchObject(
      {
        code: "SPONSOR_UNAVAILABLE",
        message: expect.stringMatching(/not answering/),
      },
    );
  });

  it("refuses an answer that is not shaped like a transaction", async () => {
    for (const body of [
      {},
      { ...built, lastValidBlockHeight: "10" },
      { ...built, requiredSigners: [1] },
    ]) {
      const { fetcher } = answering(200, body);
      await expect(createPaymentsApi({ fetch: fetcher }).deposit(request)).rejects.toMatchObject({
        code: "BAD_ANSWER",
      });
    }
    const notJson = (async () =>
      new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    await expect(createPaymentsApi({ fetch: notJson }).deposit(request)).rejects.toMatchObject({
      code: "BAD_ANSWER",
    });
  });

  it("gives up after its timeout", async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      })) as unknown as typeof fetch;
    const error = await createPaymentsApi({ fetch: hanging, timeoutMs: 20 })
      .deposit(request)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "UNREACHABLE" });
  });

  it("refuses an amount a JSON number cannot carry exactly", async () => {
    const { fetcher } = answering(200, built);
    await expect(
      createPaymentsApi({ fetch: fetcher }).deposit({ ...request, atoms: 2n ** 60n }),
    ).rejects.toMatchObject({ code: "AMOUNT_TOO_LARGE" });
  });
});
