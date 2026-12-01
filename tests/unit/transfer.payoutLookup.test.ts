import { Connection, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { findPayout } from "@/lib/transfer/shuttle";
import recorded from "./fixtures/withdrawal-payout-v1.json";

/*
 * A real 5 USDC gasless withdrawal on Solana mainnet, its RPC answers recorded
 * once and replayed through a real web3.js Connection. MagicBlock pays it out
 * in a version 1 transaction from the mint-wide vault, and the ephemeral token
 * program step that names the shuttle runs inside a delegation program call.
 */

const OWNER = new PublicKey("B43VCfu8VaBR3EJ8WMb7zKA398k7E3fv8RQu7nikJqFS");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const SHUTTLE = new PublicKey("88Hm1PHPfhcGSLd4vZCZd94Q8AXkjxiyoFCYPj1XLf9R");
const SETUP =
  "5fBW4xwHcQ9zZRLfUMq1oJMr6BiiTLc3sZyu5RSfn15puDXbzNA1XDCE48KFScX3rVBzQ5AcfJgo5JdTvUiZ9Qjf";
const PAYOUT =
  "2SijQnzkA9GKKMWNUPiWti6uLHdWFr1jFocLnvCqGsD4UhWiC6k12JN1W1rSoQnvGAdANZsRF1S1npQBSC7b1ZQk";
const ATOMS = 5_000_000n;
const OWNER_USDC_ACCOUNT = "2DfLj13HcSFVywTzBRxXYw31GkgmXzRxzkYV1VXKqKoM";
const EPHEMERAL_TOKEN_PROGRAM = "SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2";
const VAULT_OWNER = new PublicKey("5inNvZhedNg28nwPSdZQ2tJue9VtDxgyf1oiSGbhHxuw");

type Call = { method: string; params: unknown[]; response: Record<string, unknown> };
type RpcRequest = { id: string; method: string; params: unknown[] };

const versionOf = (params: unknown[]) =>
  (params[1] as { maxSupportedTransactionVersion?: number } | undefined)
    ?.maxSupportedTransactionVersion;

const answerFrom = (calls: Call[], request: RpcRequest) => {
  const match = calls.find(
    (call) =>
      call.method === request.method &&
      call.params[0] === request.params[0] &&
      versionOf(call.params) === versionOf(request.params),
  );
  if (!match) throw new Error(`no recorded answer for ${request.method} ${request.params[0]}`);
  return match.response;
};

function replayingConnection(
  transform: (request: RpcRequest, answer: Record<string, unknown>) => Record<string, unknown> = (
    _,
    answer,
  ) => answer,
) {
  const replay = async (_url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as RpcRequest;
    const answer = transform(request, answerFrom(recorded as Call[], request));
    return new Response(JSON.stringify({ ...answer, id: request.id }), {
      headers: { "content-type": "application/json" },
    });
  };
  return new Connection("http://replay.invalid", {
    commitment: "confirmed",
    fetch: replay as typeof fetch,
  });
}

const lookFor = (
  solana: Connection,
  parts: { owner?: PublicKey; atoms?: bigint; known?: string },
) =>
  findPayout(solana, {
    shuttle: SHUTTLE,
    owner: parts.owner ?? OWNER,
    mint: USDC,
    atoms: parts.atoms ?? ATOMS,
    setup: SETUP,
    known: parts.known,
  });

type RecordedPayout = {
  transaction: {
    message: {
      accountKeys: string[];
      header: { numReadonlyUnsignedAccounts: number };
    };
  };
  meta: {
    innerInstructions: Array<{
      instructions: Array<{ programIdIndex: number; accounts: number[] }>;
    }>;
  };
};

const editingPayout = (edit: (payout: RecordedPayout) => void) =>
  replayingConnection((request, answer) => {
    if (request.method !== "getTransaction" || request.params[0] !== PAYOUT) return answer;
    const result = structuredClone(answer.result) as RecordedPayout;
    edit(result);
    return { ...answer, result };
  });

const versionZeroRefusal = (recorded as Call[]).find(
  (call) => call.method === "getTransaction" && versionOf(call.params) === 0,
)!.response;

describe("findPayout on a real mainnet gasless withdrawal", () => {
  it("finds the version 1 payout in the shuttle's history", async () => {
    await expect(lookFor(replayingConnection(), {})).resolves.toEqual({
      state: "found",
      signature: PAYOUT,
    });
  });

  it("confirms a payout already written down without reading the history", async () => {
    await expect(lookFor(replayingConnection(), { known: PAYOUT })).resolves.toEqual({
      state: "found",
      signature: PAYOUT,
    });
  });

  it("counts the token program step nested in the delegation program call", async () => {
    const withoutInner = editingPayout((payout) => {
      payout.meta.innerInstructions = [];
    });
    await expect(lookFor(withoutInner, {})).resolves.toEqual({ state: "none" });
  });

  it("does not take a call that closes this shuttle beside another payment to the owner", async () => {
    const closeOnly = editingPayout((payout) => {
      const keys = payout.transaction.message.accountKeys;
      const program = keys.indexOf(EPHEMERAL_TOKEN_PROGRAM);
      const ownerAccount = keys.indexOf(OWNER_USDC_ACCOUNT);
      for (const group of payout.meta.innerInstructions) {
        for (const call of group.instructions) {
          if (call.programIdIndex === program) {
            call.accounts = call.accounts.filter((account) => account !== ownerAccount);
          }
        }
      }
    });
    await expect(lookFor(closeOnly, {})).resolves.toEqual({ state: "none" });
  });

  it("does not take a shuttle that the payout only reads", async () => {
    const readOnlyShuttle = editingPayout((payout) => {
      const { accountKeys, header } = payout.transaction.message;
      header.numReadonlyUnsignedAccounts =
        accountKeys.length - accountKeys.indexOf(SHUTTLE.toBase58());
    });
    await expect(lookFor(readOnlyShuttle, {})).resolves.toEqual({ state: "none" });
  });

  it("does not take the payout for another wallet whose token account it debits", async () => {
    await expect(lookFor(replayingConnection(), { owner: VAULT_OWNER })).resolves.toEqual({
      state: "none",
    });
  });

  it("does not take a smaller payment for the full withdrawal", async () => {
    await expect(lookFor(replayingConnection(), { atoms: ATOMS + 1n })).resolves.toEqual({
      state: "none",
    });
  });

  it("stays unscannable, never none, when the node refuses the payout's version", async () => {
    const refusing = replayingConnection((request, answer) =>
      request.method === "getTransaction" ? versionZeroRefusal : answer,
    );
    await expect(lookFor(refusing, {})).resolves.toEqual({ state: "unscannable" });
  });
});
