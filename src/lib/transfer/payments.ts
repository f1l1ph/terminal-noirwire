import { PublicKey } from "@solana/web3.js";
import { MAINNET_PINS, MAINNET_RELAY } from "../rollup/pins";

/** What the app pins about the fee-sponsoring service, as keys: who pays and signs first, who is paid the relay fee, and what that fee and the smallest transfer are. */
export interface RelayTerms {
  sponsor: PublicKey;
  feeAccount: PublicKey;
  feeAtoms: bigint;
  minAtoms: bigint;
  /** The rollup endpoint the service must name, when it names one. */
  rollupRpcUrl: string;
}

/** The pinned terms of a mainnet build. */
export function mainnetRelayTerms(): RelayTerms {
  return {
    sponsor: new PublicKey(MAINNET_RELAY.sponsor),
    feeAccount: new PublicKey(MAINNET_RELAY.feeAccount),
    feeAtoms: MAINNET_RELAY.feeAtoms,
    minAtoms: MAINNET_RELAY.minAtoms,
    rollupRpcUrl: MAINNET_PINS.rollupRpcUrl,
  };
}

/** What a deposit asks the service to build. Everything but the amount and the privacy of the balance is fixed by the pins. */
export interface DepositRequest {
  owner: PublicKey;
  mint: PublicKey;
  validator: PublicKey;
  atoms: bigint;
}

/** What a withdrawal asks the service to build: the relay fee is paid from the wallet's USDC on Solana, on top of the amount, so the wallet receives the whole amount and needs no SOL. */
export interface WithdrawRequest {
  owner: PublicKey;
  mint: PublicKey;
  validator: PublicKey;
  atoms: bigint;
  /** Where the relay fee comes from: the wallet's USDC on Solana (the default), or, for an owner that holds nothing on Solana, out of the amount inside the rollup, so the owner receives the amount less the fee. */
  feeBalance?: "base" | "ephemeral";
}

/** The service's answer: a transaction its sponsor has signed as fee payer and the owner has not. Nothing in it is trusted until `sponsoredRefusal` has judged it. */
export interface BuiltTransaction {
  kind: string;
  version: string;
  transactionBase64: string;
  /** Where the service says the transaction goes: the base chain or the rollup. */
  sendTo: string;
  recentBlockhash: string;
  lastValidBlockHeight: number;
  requiredSigners: string[];
  /** The rollup validator the service says it built for. */
  validator?: string;
  /** Present only when the service names a rollup endpoint to send to. */
  sendRpcEndpoint?: string;
}

/** The service as the transfers see it, so a test can fake it. */
export interface PaymentsApi {
  deposit(request: DepositRequest): Promise<BuiltTransaction>;
  withdraw(request: WithdrawRequest): Promise<BuiltTransaction>;
}

/** The service could not build the transaction. `message` is plain text safe to show. */
export class PaymentsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PaymentsError";
    this.code = code;
  }
}

const TIMEOUT_MS = 15_000;

const UNAVAILABLE =
  "The fee service that pays your network fees is not answering right now. Try again in a moment. Nothing was sent.";

const KNOWN: Record<string, string> = {
  INSUFFICIENT_EPHEMERAL_BALANCE:
    "The trading balance does not cover this amount yet. Nothing was sent.",
  SPONSOR_UNAVAILABLE:
    "The fee service that pays your network fees is out of funds right now. Try again later. Nothing was sent.",
};

export interface PaymentsApiOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  cluster?: string;
  timeoutMs?: number;
  /**
   * The bearer token for reads the service makes of the private rollup, when
   * the request needs one. The launch routes (a gasless deposit, and a
   * withdrawal whose fee is paid on Solana) build without it; it is kept in
   * one place so a route that reads the rollup can supply it later without
   * touching the calls.
   */
  authorization?: () => Promise<string | undefined>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A built transaction, or null when the answer is not shaped like one. */
function builtFrom(answer: unknown): BuiltTransaction | null {
  if (!isRecord(answer)) return null;
  const { kind, version, transactionBase64, sendTo, recentBlockhash, lastValidBlockHeight } =
    answer;
  const signers = answer.requiredSigners;
  if (
    typeof kind !== "string" ||
    typeof version !== "string" ||
    typeof transactionBase64 !== "string" ||
    typeof sendTo !== "string" ||
    typeof recentBlockhash !== "string" ||
    typeof lastValidBlockHeight !== "number" ||
    !Array.isArray(signers) ||
    !signers.every((signer) => typeof signer === "string")
  ) {
    return null;
  }
  return {
    kind,
    version,
    transactionBase64,
    sendTo,
    recentBlockhash,
    lastValidBlockHeight,
    requiredSigners: signers as string[],
    ...(typeof answer.validator === "string" ? { validator: answer.validator } : {}),
    ...(typeof answer.sendRpcEndpoint === "string"
      ? { sendRpcEndpoint: answer.sendRpcEndpoint }
      : {}),
  };
}

/** The HTTP client of the fee-sponsoring service: a timeout on every call, and every failure a `PaymentsError` with plain words. */
export function createPaymentsApi(options: PaymentsApiOptions = {}): PaymentsApi {
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  const baseUrl = (options.baseUrl ?? MAINNET_RELAY.apiUrl).replace(/\/+$/, "");
  const cluster = options.cluster ?? MAINNET_RELAY.cluster;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  async function build(path: string, body: Record<string, unknown>, atoms: bigint) {
    if (atoms > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new PaymentsError("AMOUNT_TOO_LARGE", "That amount is too large. Nothing was sent.");
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    const token = await options.authorization?.();
    if (token) headers.authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await send(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...body, cluster, gasless: true, idempotent: true }),
        signal: AbortSignal.timeout(timeoutMs),
        credentials: "omit",
      });
    } catch {
      throw new PaymentsError("UNREACHABLE", UNAVAILABLE);
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      throw new PaymentsError("BAD_ANSWER", UNAVAILABLE);
    }
    if (!response.ok) {
      const code =
        isRecord(answer) && isRecord(answer.error) && typeof answer.error.code === "string"
          ? answer.error.code
          : `HTTP_${response.status}`;
      throw new PaymentsError(
        code,
        response.status >= 500 ? UNAVAILABLE : (KNOWN[code] ?? `${UNAVAILABLE} (${code})`),
      );
    }
    const built = builtFrom(answer);
    if (!built) throw new PaymentsError("BAD_ANSWER", UNAVAILABLE);
    return built;
  }

  return {
    deposit: (request) =>
      build(
        "/v1/spl/deposit",
        {
          owner: request.owner.toBase58(),
          mint: request.mint.toBase58(),
          validator: request.validator.toBase58(),
          amount: Number(request.atoms),
          private: false,
          initIfMissing: true,
          initVaultIfMissing: false,
          initAtasIfMissing: false,
        },
        request.atoms,
      ),
    withdraw: (request) =>
      build(
        "/v1/spl/withdraw",
        {
          owner: request.owner.toBase58(),
          mint: request.mint.toBase58(),
          validator: request.validator.toBase58(),
          amount: Number(request.atoms),
          feeBalance: request.feeBalance ?? "base",
          initIfMissing: true,
          initAtasIfMissing: false,
        },
        request.atoms,
      ),
  };
}
