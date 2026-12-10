import { describe, expect, it } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { depositKeyLogin } from "@/lib/transfer/mainnetEnv";
import { base58Of } from "@/lib/transfer/send";

const key = Keypair.generate();

const challengeFor = (who: PublicKey) =>
  `Login to Query Filtering Service\nTimestamp: 1796889282\nUser: ${who.toBase58()}`;

/** The service: its challenge for the key, then the answer to the login. */
const service = (challenge: string, login: { status: number; body: unknown }) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return url.includes("/v1/spl/challenge")
      ? new Response(JSON.stringify({ challenge }), { status: 200 })
      : new Response(JSON.stringify(login.body), { status: login.status });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
};

describe("the deposit key's login to the fee service", () => {
  it("signs the service's challenge with the key and returns the token", async () => {
    const challenge = challengeFor(key.publicKey);
    const { calls, fetcher } = service(challenge, {
      status: 200,
      body: { token: "deposit.key.login.token" },
    });
    expect(await depositKeyLogin(key, { fetch: fetcher })(key.publicKey)).toBe(
      "deposit.key.login.token",
    );
    expect(calls.map((call) => call.url)).toEqual([
      `https://payments.magicblock.app/v1/spl/challenge?pubkey=${key.publicKey.toBase58()}&cluster=mainnet-private`,
      "https://payments.magicblock.app/v1/spl/login",
    ]);
    expect(calls[1].init.method).toBe("POST");
    expect(calls[1].init.credentials).toBe("omit");
    expect(JSON.parse(calls[1].init.body as string)).toEqual({
      pubkey: key.publicKey.toBase58(),
      challenge,
      signature: base58Of(nacl.sign.detached(new TextEncoder().encode(challenge), key.secretKey)),
      cluster: "mainnet-private",
    });
  });

  it("logs in for the deposit key alone, never for another owner", async () => {
    const { calls, fetcher } = service(challengeFor(key.publicKey), {
      status: 200,
      body: { token: "deposit.key.login.token" },
    });
    expect(await depositKeyLogin(key, { fetch: fetcher })(Keypair.generate().publicKey)).toBe(
      undefined,
    );
    expect(calls).toHaveLength(0);
  });

  it("signs nothing when the challenge is not a sign-in naming the key", async () => {
    const { calls, fetcher } = service(challengeFor(Keypair.generate().publicKey), {
      status: 200,
      body: { token: "deposit.key.login.token" },
    });
    await expect(depositKeyLogin(key, { fetch: fetcher })(key.publicKey)).rejects.toMatchObject({
      name: "PaymentsError",
      code: "NOT_A_SIGN_IN",
    });
    expect(calls).toHaveLength(1);
  });

  it("fails as a PaymentsError when the service gives no token", async () => {
    const { fetcher } = service(challengeFor(key.publicKey), {
      status: 401,
      body: { error: { code: "BAD_SIGNATURE" } },
    });
    await expect(depositKeyLogin(key, { fetch: fetcher })(key.publicKey)).rejects.toMatchObject({
      name: "PaymentsError",
      code: "LOGIN_FAILED",
    });
  });
});
