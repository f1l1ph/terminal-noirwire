import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { DEPOSIT_SPONSOR_UNSET, MAINNET_DEPOSIT_SPONSOR } from "@/lib/rollup/pins";
import {
  DepositSponsorError,
  createDepositSponsorApi,
  depositRefusalOf,
  mainnetSponsorPin,
  sponsorPinRefusal,
  termsRefusal,
} from "@/lib/transfer/depositSponsor";

const sponsor = Keypair.generate().publicKey;

const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const api = (fetchFn: typeof fetch) =>
  createDepositSponsorApi({ baseUrl: "https://sim.test/", fetch: fetchFn });

const termsBody = {
  sponsor: sponsor.toBase58(),
  feeAtoms: "100000",
  rentFeeAtoms: "400000",
  minAtoms: "1000000",
  maxComputeUnits: 50000,
  maxMicroLamportsPerCu: 50000,
};

const okTerms = () => new Response(JSON.stringify(termsBody), { status: 200 });

const html404 = () =>
  new Response("<html><body>404 Not Found</body></html>", {
    status: 404,
    headers: { "content-type": "text/html" },
  });

const scripted = (answers: Record<string, () => Response>) => {
  const urls: string[] = [];
  const fetchFn = (async (url: string) => {
    urls.push(url);
    const answer = answers[new URL(url).pathname];
    if (!answer) throw new Error("unexpected request");
    return answer();
  }) as unknown as typeof fetch;
  return { urls, fetchFn };
};

describe("the deposit service client", () => {
  it("reads the terms from the v2 path", async () => {
    const highCaps = () =>
      new Response(
        JSON.stringify({ ...termsBody, maxComputeUnits: 200000, maxMicroLamportsPerCu: 1000000 }),
        { status: 200 },
      );
    const { urls, fetchFn } = scripted({ "/v2/deposit/terms": highCaps });
    const terms = await api(fetchFn).terms();
    expect(urls).toEqual(["https://sim.test/v2/deposit/terms"]);
    expect(terms).toMatchObject({
      feeAtoms: 100_000n,
      rentFeeAtoms: 400_000n,
      minAtoms: 1_000_000n,
      maxComputeUnits: 200_000,
      maxMicroLamportsPerCu: 1_000_000,
    });
    expect(terms.sponsor.equals(sponsor)).toBe(true);
  });

  describe("when the service predates the v2 terms path", () => {
    it("reads v1 when v2 answers 404 with an HTML page", async () => {
      const { urls, fetchFn } = scripted({
        "/v2/deposit/terms": html404,
        "/v1/deposit/terms": okTerms,
      });
      const terms = await api(fetchFn).terms();
      expect(urls).toEqual([
        "https://sim.test/v2/deposit/terms",
        "https://sim.test/v1/deposit/terms",
      ]);
      expect(terms.maxComputeUnits).toBe(50_000);
    });

    it("gives v1's failure when v1 fails too", async () => {
      const { fetchFn } = scripted({
        "/v2/deposit/terms": html404,
        "/v1/deposit/terms": () => new Response("{}", { status: 429 }),
      });
      const error = await api(fetchFn)
        .terms()
        .catch((caught: unknown) => caught);
      expect((error as DepositSponsorError).code).toBe("RATE_LIMITED");
    });

    it("does not read v1 when v2 fails any other way", async () => {
      for (const status of [503, 500]) {
        const { urls, fetchFn } = scripted({
          "/v2/deposit/terms": () => new Response("{}", { status }),
        });
        await api(fetchFn)
          .terms()
          .catch(() => undefined);
        expect(urls, String(status)).toEqual(["https://sim.test/v2/deposit/terms"]);
      }
    });
  });

  it("sends the owner, and for a return the key as well", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const spy = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) });
      return new Response(JSON.stringify({ transaction: "AAAA" }), { status: 200 });
    }) as unknown as typeof fetch;
    const owner = Keypair.generate().publicKey;
    const key = Keypair.generate().publicKey;
    expect(await api(spy).sponsor(owner, "tx")).toBe("AAAA");
    expect(await api(spy).sponsorReturn(owner, key, "tx")).toBe("AAAA");
    expect(calls).toEqual([
      {
        url: "https://sim.test/v1/deposit/sponsor",
        body: { owner: owner.toBase58(), transaction: "tx" },
      },
      {
        url: "https://sim.test/v1/deposit/sponsor-return",
        body: { key: key.toBase58(), owner: owner.toBase58(), transaction: "tx" },
      },
    ]);
  });

  it("turns each failure into plain words that say nothing was sent", async () => {
    const refused = await api(reply(400, { error: "The amount is too small" }))
      .sponsor(sponsor, "tx")
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DepositSponsorError);
    expect((refused as Error).message).toBe(
      "The deposit service refused it: The amount is too small. Nothing was sent.",
    );
    for (const [status, body, code] of [
      [429, { error: "x" }, "RATE_LIMITED"],
      [503, { error: "x" }, "PAUSED"],
      [503, {}, "UNAVAILABLE"],
      [502, { error: "x" }, "UNAVAILABLE"],
    ] as const) {
      const error = await api(reply(status, body))
        .sponsor(sponsor, "tx")
        .catch((caught: unknown) => caught);
      expect((error as DepositSponsorError).code).toBe(code);
      expect((error as Error).message).toMatch(/Nothing was sent/);
    }
    const htmlLimited = (async () =>
      new Response("<html>slow down</html>", { status: 429 })) as unknown as typeof fetch;
    const limited = await api(htmlLimited)
      .sponsor(sponsor, "tx")
      .catch((caught: unknown) => caught);
    expect((limited as DepositSponsorError).code).toBe("RATE_LIMITED");
    const down = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(
      (
        (await api(down)
          .terms()
          .catch((e: unknown) => e)) as DepositSponsorError
      ).code,
    ).toBe("UNREACHABLE");
    const bad = await api(reply(200, { nonsense: true }))
      .terms()
      .catch((error: unknown) => error);
    expect((bad as DepositSponsorError).code).toBe("BAD_ANSWER");
  });
});

describe("depositRefusalOf", () => {
  const cases: Array<[string, string]> = [
    [
      "the priority fee (compute unit limit times price) must be at most 1000000 lamports",
      "priority_fee",
    ],
    ["the compute unit limit must be between 1 and 1400000", "compute_limit"],
    ["the first instruction must set the compute unit limit", "compute_limit"],
    ["the second instruction must set the compute unit price", "compute_limit"],
    ["this wallet already has as many deposit keys as the sponsor allows", "key_limit"],
    ["the fee transfer must be exactly 10000 atoms to the sponsor", "amount_or_fee"],
    ["the deposit must be at least 1000000 atoms", "amount_or_fee"],
    [
      "the transfer that pays for the account must be exactly 150000 atoms to the sponsor",
      "amount_or_fee",
    ],
    [
      'Solana would refuse this transaction ({"InstructionError":[4,"ComputationalBudgetExceeded"]}): Program log: out of compute',
      "simulation",
    ],
    [
      "the transaction must be signed by exactly the sponsor and the wallet, and on a deposit also the deposit key",
      "other",
    ],
    ["the sponsor must be the fee payer", "other"],
    ["a wallet assertion may not name the sponsor", "other"],
    ["the transaction must hold 5 instructions, besides wallet assertions", "other"],
    ["the third instruction must create the receiving USDC account (idempotent)", "other"],
    ["a transfer must be a USDC TransferChecked with 6 decimals", "other"],
    ["a version 0 transaction is not accepted: send a legacy transaction", "other"],
    ["the transaction cannot be read as a Solana transaction", "other"],
    ["this deposit key was made for another wallet", "other"],
    ["the wallet address is not a valid address", "other"],
    ["the transaction's blockhash is too old: build it again and sign it again", "other"],
    ['Solana would refuse this transaction ("AccountNotFound")', "simulation"],
    ["something nobody wrote yet", "other"],
  ];

  it.each(cases)("buckets %j as %s", (text, bucket) => {
    expect(depositRefusalOf(text)).toBe(bucket);
  });

  it("carries the bucket on the error for a refusal, a rate limit and a pause, and on nothing else", async () => {
    const caught = async (status: number, body: unknown) =>
      (await api(reply(status, body))
        .sponsor(sponsor, "tx")
        .catch((error: unknown) => error)) as DepositSponsorError;
    expect(
      (await caught(400, { error: "the compute unit limit must be between 1 and 5" })).refusal,
    ).toBe("compute_limit");
    expect((await caught(429, { error: "x" })).refusal).toBe("rate_limited");
    expect(
      (
        await caught(503, {
          error: "deposits cannot be sponsored right now: the sponsor is low on SOL",
        })
      ).refusal,
    ).toBe("sponsor_unavailable");
    expect((await caught(502, { error: "x" })).refusal).toBeUndefined();
  });
});

describe("the sponsor pin", () => {
  it("pins the real mainnet sponsor with a fee cap of 0.25 USDC", () => {
    expect(MAINNET_DEPOSIT_SPONSOR.sponsor).toBe("5cB71gGg37mwbznkGN8NMVDGuUdxAjCVggGLCWiywp9p");
    expect(mainnetSponsorPin().maxFeeAtoms).toBe(250_000n);
    expect(sponsorPinRefusal(mainnetSponsorPin())).toBeNull();
  });

  it("fails closed for a build that pins no sponsor", () => {
    const unset = {
      sponsor: new PublicKey(DEPOSIT_SPONSOR_UNSET),
      maxFeeAtoms: 250_000n,
      maxRentFeeAtoms: 1_000_000n,
    };
    expect(sponsorPinRefusal(unset)).toMatch(/not switched on yet/);
  });

  it("accepts terms within the pin and refuses another sponsor or a higher fee", () => {
    const pin = { sponsor, maxFeeAtoms: 250_000n, maxRentFeeAtoms: 1_000_000n };
    const terms = {
      sponsor,
      feeAtoms: 250_000n,
      rentFeeAtoms: 1_000_000n,
      minAtoms: 1n,
      maxComputeUnits: 1,
      maxMicroLamportsPerCu: 1,
    };
    expect(termsRefusal(pin, terms)).toBeNull();
    expect(termsRefusal(pin, { ...terms, feeAtoms: 250_001n })).toMatch(/higher fee/);
    expect(termsRefusal(pin, { ...terms, rentFeeAtoms: 1_000_001n })).toMatch(/account setup fee/);
    expect(termsRefusal(pin, { ...terms, sponsor: Keypair.generate().publicKey })).toMatch(
      /different sponsor/,
    );
  });
});
