import { PublicKey, Transaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { z } from "zod";
import type { DepositRefusal } from "../analytics";
import { MAINNET_DEPOSIT_SPONSOR, DEPOSIT_SPONSOR_UNSET } from "../rollup/pins";
import { MAX_COMPUTE_UNITS } from "./computeBudget";

/** What the app pins about the deposit sponsor: who it must be and the most it may charge. */
export interface SponsorPin {
  sponsor: PublicKey;
  maxFeeAtoms: bigint;
  maxRentFeeAtoms: bigint;
}

/** The pinned sponsor of a mainnet build. */
export function mainnetSponsorPin(): SponsorPin {
  return {
    sponsor: new PublicKey(MAINNET_DEPOSIT_SPONSOR.sponsor),
    maxFeeAtoms: MAINNET_DEPOSIT_SPONSOR.maxFeeAtoms,
    maxRentFeeAtoms: MAINNET_DEPOSIT_SPONSOR.maxRentFeeAtoms,
  };
}

/** What the deposit service says it asks, after it matched the pins. */
export interface DepositTerms {
  sponsor: PublicKey;
  /** What the sponsor is paid out of the wallet's USDC for a deposit. */
  feeAtoms: bigint;
  /** What the sponsor is paid once, on top, when it makes the deposit key's token account (and when it makes the wallet's on a return): the rent it lays out. */
  rentFeeAtoms: bigint;
  /** The least the wallet's first transaction may pay the deposit key, the relay fee included. */
  minAtoms: bigint;
  maxComputeUnits: number;
  maxMicroLamportsPerCu: number;
}

export type DepositSponsorErrorCode =
  "UNREACHABLE" | "BAD_ANSWER" | "REFUSED" | "RATE_LIMITED" | "PAUSED" | "UNAVAILABLE";

/** The deposit service could not do what was asked. `message` is plain text safe to show, and says nothing was sent. */
export class DepositSponsorError extends Error {
  readonly code: DepositSponsorErrorCode;
  /** Which kind of refusal the service gave, for analytics: set only on a refusal, a rate limit or a pause. */
  readonly refusal?: DepositRefusal;

  constructor(code: DepositSponsorErrorCode, message: string, refusal?: DepositRefusal) {
    super(message);
    this.name = "DepositSponsorError";
    this.code = code;
    this.refusal = refusal;
  }
}

const REFUSAL_PHRASES: ReadonlyArray<readonly [RegExp, DepositRefusal]> = [
  [/priority fee/, "priority_fee"],
  [/compute unit/, "compute_limit"],
  [/as many deposit keys/, "key_limit"],
  [/must be (exactly|at least) \d+ atoms/, "amount_or_fee"],
  [/solana would refuse/, "simulation"],
];

/** The kind of refusal the service's own words stand for, matched on fixed phrases of its texts; anything else is "other", and the text itself is never kept. */
export function depositRefusalOf(text: string): DepositRefusal {
  const lowered = text.toLowerCase();
  return REFUSAL_PHRASES.find(([phrase]) => phrase.test(lowered))?.[1] ?? "other";
}

/** The data of the `deposit_result` event for an outcome: its status, and for a refusal by the deposit service the kind of refusal. */
export function depositResultData<Status extends string>(outcome: {
  status: Status;
  sponsorRefusal?: DepositRefusal;
}): { result: Status; refusal?: DepositRefusal } {
  return outcome.status === "refused" && outcome.sponsorRefusal
    ? { result: outcome.status, refusal: outcome.sponsorRefusal }
    : { result: outcome.status };
}

/**
 * Whether the service answered and did not sign: its refusals, rate limits and
 * pauses are all given before it signs, so the transaction it was handed lacks
 * the sponsor's signature as fee payer and can never land.
 */
export const declinedUnsigned = (error: DepositSponsorError) =>
  error.code === "REFUSED" || error.code === "RATE_LIMITED" || error.code === "PAUSED";

/** The deposit service as the transfers see it, so a test can fake it. */
export interface DepositSponsorApi {
  /** The terms the service asks, unchecked: `termsRefusal` judges them. */
  terms(): Promise<DepositTerms>;
  /** Hands the wallet-signed first transaction to the service, which adds the sponsor's signature and returns the whole transaction, base64. It sends nothing. */
  sponsor(owner: PublicKey, transactionBase64: string): Promise<string>;
  /** Hands the key-signed return transaction to the service, which adds the sponsor's signature as fee payer and returns the whole transaction, base64. It sends nothing. */
  sponsorReturn(owner: PublicKey, key: PublicKey, transactionBase64: string): Promise<string>;
}

const TIMEOUT_MS = 15_000;
const SAFE_TEXT_LENGTH = 200;

const UNREACHABLE =
  "The deposit service is not answering right now. Try again in a moment. Nothing was sent.";
const BAD_ANSWER =
  "The deposit service gave an answer this app cannot read. Try again in a moment. Nothing was sent.";
const RATE_LIMITED =
  "Too many deposits were asked for just now. Try again in a minute. Nothing was sent.";
const UNAVAILABLE = "Deposits are paused for a moment. Try again later. Nothing was sent.";

const termsSchema = z.object({
  sponsor: z.string().min(32).max(44),
  feeAtoms: z.string().regex(/^\d+$/),
  rentFeeAtoms: z.string().regex(/^\d+$/),
  minAtoms: z.string().regex(/^\d+$/),
  maxComputeUnits: z.number().int().positive(),
  maxMicroLamportsPerCu: z.number().int().nonnegative(),
});

const transactionSchema = z.object({ transaction: z.string().min(1) });

const errorSchema = z.object({ error: z.string() });

/** The service's own words for a refusal, cut to one short line, with any address removed. */
function plainReason(text: string): string {
  const line = text
    .split("\n")[0]
    .replace(/\bhttps?:\/\/\S+/g, "[address]")
    .trim();
  const short = line.length > SAFE_TEXT_LENGTH ? `${line.slice(0, SAFE_TEXT_LENGTH)}...` : line;
  return short.endsWith(".") ? short : `${short}.`;
}

/** What a call answers for a 404 it was told to tolerate: a service that predates the path. */
const NOT_FOUND = Symbol("not found");

export interface DepositSponsorOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** The HTTP client of the deposit service: a timeout on every call, and every failure a `DepositSponsorError` with plain words. */
export function createDepositSponsorApi(options: DepositSponsorOptions): DepositSponsorApi {
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  /** With `tolerateNotFound`, a 404 (whatever its body) answers `NOT_FOUND` before any body is read. */
  async function call(
    path: string,
    {
      body,
      tolerateNotFound = false,
    }: { body?: Record<string, string>; tolerateNotFound?: boolean } = {},
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await send(`${baseUrl}${path}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", accept: "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        credentials: "omit",
      });
    } catch {
      throw new DepositSponsorError("UNREACHABLE", UNREACHABLE);
    }
    if (response.status === 429) {
      throw new DepositSponsorError("RATE_LIMITED", RATE_LIMITED, "rate_limited");
    }
    if (tolerateNotFound && response.status === 404) return NOT_FOUND;
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      throw new DepositSponsorError(response.ok ? "BAD_ANSWER" : "UNAVAILABLE", BAD_ANSWER);
    }
    if (response.ok) return answer;
    const reason = errorSchema.safeParse(answer);
    if (response.status === 400 && reason.success) {
      throw new DepositSponsorError(
        "REFUSED",
        `The deposit service refused it: ${plainReason(reason.data.error)} Nothing was sent.`,
        depositRefusalOf(reason.data.error),
      );
    }
    if (response.status === 503 && reason.success) {
      throw new DepositSponsorError("PAUSED", UNAVAILABLE, "sponsor_unavailable");
    }
    throw new DepositSponsorError("UNAVAILABLE", UNAVAILABLE);
  }

  const cosigned = async (path: string, body: Record<string, string>) => {
    const parsed = transactionSchema.safeParse(await call(path, { body }));
    if (!parsed.success) throw new DepositSponsorError("BAD_ANSWER", BAD_ANSWER);
    return parsed.data.transaction;
  };

  return {
    terms: async () => {
      const current = await call("/v2/deposit/terms", { tolerateNotFound: true });
      const parsed = termsSchema.safeParse(
        current === NOT_FOUND ? await call("/v1/deposit/terms") : current,
      );
      if (!parsed.success) throw new DepositSponsorError("BAD_ANSWER", BAD_ANSWER);
      try {
        return {
          sponsor: new PublicKey(parsed.data.sponsor),
          feeAtoms: BigInt(parsed.data.feeAtoms),
          rentFeeAtoms: BigInt(parsed.data.rentFeeAtoms),
          minAtoms: BigInt(parsed.data.minAtoms),
          maxComputeUnits: parsed.data.maxComputeUnits,
          maxMicroLamportsPerCu: parsed.data.maxMicroLamportsPerCu,
        };
      } catch {
        throw new DepositSponsorError("BAD_ANSWER", BAD_ANSWER);
      }
    },
    sponsor: (owner, transactionBase64) =>
      cosigned("/v1/deposit/sponsor", {
        owner: owner.toBase58(),
        transaction: transactionBase64,
      }),
    sponsorReturn: (owner, key, transactionBase64) =>
      cosigned("/v1/deposit/sponsor-return", {
        key: key.toBase58(),
        owner: owner.toBase58(),
        transaction: transactionBase64,
      }),
  };
}

/** The refusal for a build that does not yet pin a real sponsor: nothing is asked of the service or the wallet. */
export const SPONSOR_NOT_PINNED =
  "Deposits are not switched on yet, so nothing was started. Nothing was sent.";

/** Why the pin cannot be trusted at all, or null: a build that still carries the placeholder refuses every deposit. */
export function sponsorPinRefusal(pin: SponsorPin): string | null {
  return pin.sponsor.equals(PublicKey.default) || pin.sponsor.toBase58() === DEPOSIT_SPONSOR_UNSET
    ? SPONSOR_NOT_PINNED
    : null;
}

/** Why the service's terms are not the ones this build pins, or null: its sponsor must be the pinned key, its fees within the pinned maximums, and the compute units it allows no more than Solana's own maximum. The wallet may set the limit and the price per unit up to those terms, which bound what a change can cost the service. */
export function termsRefusal(pin: SponsorPin, terms: DepositTerms): string | null {
  if (!terms.sponsor.equals(pin.sponsor)) {
    return "The deposit service names a different sponsor than this app expects, so nothing was started. Nothing was sent.";
  }
  if (terms.feeAtoms > pin.maxFeeAtoms) {
    return "The deposit service asks a higher fee than this app allows, so nothing was started. Nothing was sent.";
  }
  if (terms.rentFeeAtoms > pin.maxRentFeeAtoms) {
    return "The deposit service asks a higher account setup fee than this app allows, so nothing was started. Nothing was sent.";
  }
  if (terms.maxComputeUnits > MAX_COMPUTE_UNITS) {
    return "The deposit service allows more network work than this app accepts, so nothing was started. Nothing was sent.";
  }
  return null;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, at) => byte === b[at]);

/**
 * Why what the deposit service sent back is not the transaction it was given,
 * or null: the message must be the one sent byte for byte, the first signer's
 * signatures the ones already on it, the sponsor's signature present and valid
 * over it, and no other signature anywhere. `firsts` are whoever signed before
 * the service: the owner and then the deposit key for the deposit's first
 * transaction, the deposit key alone for a return.
 */
export function cosignedRefusal(
  sent: Transaction,
  returned: Transaction,
  firsts: PublicKey[],
  sponsor: PublicKey,
): string | null {
  let before: Uint8Array;
  let after: Uint8Array;
  try {
    before = sent.serializeMessage();
    after = returned.serializeMessage();
  } catch {
    return "the transaction the service returned cannot be read";
  }
  if (!sameBytes(before, after)) return "the service changed the transaction";
  for (const first of firsts) {
    const had = sent.signatures.find((entry) => entry.publicKey.equals(first))?.signature;
    const has = returned.signatures.find((entry) => entry.publicKey.equals(first))?.signature;
    if (!had || !has || !sameBytes(had, has)) {
      return "the signature already on the transaction was removed or changed";
    }
    if (!nacl.sign.detached.verify(after, has, first.toBytes())) {
      return "the signature already on the transaction does not verify";
    }
  }
  const paid = returned.signatures.find((entry) => entry.publicKey.equals(sponsor))?.signature;
  if (!paid || !nacl.sign.detached.verify(after, paid, sponsor.toBytes())) {
    return "the sponsor's signature is missing or does not match the transaction";
  }
  if (returned.signatures.length !== firsts.length + 1 || !returned.feePayer?.equals(sponsor)) {
    return "the transaction carries other signatures";
  }
  return null;
}
