/**
 * What a mainnet build trades on, fixed in code. A test network reads all of
 * this from `GET /v1/deployment`; on mainnet neither the environment nor the
 * service gets a say, because a wrong program, rollup or token here is real
 * money signed to the wrong place.
 */
export interface NetworkPins {
  network: string;
  programId: string;
  /** No trailing slash: the SDK appends `/auth/challenge`. */
  rollupRpcUrl: string;
  rollupWsUrl: string;
  /** The identity the rollup itself must report; never read from the deployment answer. */
  validator: string;
  /** The Solana cluster's genesis hash, which the Solana RPC must report before the owner signs. */
  solanaGenesis: string;
  /** The collateral and quote token. */
  usdcMint: string;
  /** The only markets launched on this network. */
  marketIds: readonly number[];
}

export const MAINNET_PINS: Readonly<NetworkPins> = Object.freeze({
  network: "mainnet",
  programId: "BrUoDsreaeXWypVxh6LoGseqwB4TZVJZBxvhfxXprvwP",
  rollupRpcUrl: "https://mainnet-tee.magicblock.app",
  rollupWsUrl: "wss://mainnet-tee.magicblock.app",
  validator: "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo",
  solanaGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  marketIds: Object.freeze([0]),
});

/**
 * The fee-sponsoring payments service a mainnet build builds gasless transfers
 * with, fixed in code like the pins above. The service builds a transaction
 * that its sponsor pays for and has already signed; the wallet signs it only
 * after it matches, byte for byte, what this build would have built itself.
 */
export interface RelayPins {
  apiUrl: string;
  /** The cluster the service builds for: the private rollup this build trades on. */
  cluster: string;
  /** The account that pays the network fees and signs first. */
  sponsor: string;
  /** The token account the relay fee is paid to. */
  feeAccount: string;
  /** The relay fee, in atoms of the USDC mint. */
  feeAtoms: bigint;
  /** The least a gasless transfer moves, in atoms. */
  minAtoms: bigint;
}

export const MAINNET_RELAY: Readonly<RelayPins> = Object.freeze({
  apiUrl: "https://payments.magicblock.app",
  cluster: "mainnet-private",
  sponsor: "CrankS2fXgMGvQJ3VBrZmRfGrfogDY6pq5YcgkPEpSNf",
  feeAccount: "Dvny9JH6iDMrttxgzrHixa9o4T7GuHx3AhSduSwr16xu",
  feeAtoms: 200_000n,
  minAtoms: 500_000n,
});

/**
 * The address a build carries when it pins no deposit sponsor. It is the system
 * program, which can never be the sponsor, so a build that carries it refuses
 * every deposit with a plain message instead of trusting whatever key the
 * deposit service names.
 */
export const DEPOSIT_SPONSOR_UNSET = "11111111111111111111111111111111";

/**
 * Who pays the network fees of a deposit's first transaction, fixed in code.
 * The deposit service must name exactly this key and ask no more than the
 * pinned fee, or no deposit starts. The wallet signs that transaction first and
 * the sponsor adds its own signature as fee payer afterwards.
 */
export interface DepositSponsorPins {
  /** The account that pays the fees of the deposit's first transaction and is paid its fee. */
  sponsor: string;
  /** The most the sponsor may charge for a deposit, in atoms of the USDC mint. */
  maxFeeAtoms: bigint;
  /** The most the sponsor may charge once for making a token account it pays the rent of, in atoms of the USDC mint. */
  maxRentFeeAtoms: bigint;
}

export const MAINNET_DEPOSIT_SPONSOR: Readonly<DepositSponsorPins> = Object.freeze({
  sponsor: "5cB71gGg37mwbznkGN8NMVDGuUdxAjCVggGLCWiywp9p",
  maxFeeAtoms: 250_000n,
  maxRentFeeAtoms: 1_000_000n,
});

interface DeploymentFacts {
  network: string;
  programId: string;
  markets: readonly { marketId: number; quoteToken: { mint: string } }[];
}

/**
 * The first way `deployment` disagrees with `pins`, or null when it agrees. A
 * market the pins do not list is not checked and not traded: the caller drops it.
 */
export function pinRefusal(pins: NetworkPins, deployment: DeploymentFacts): string | null {
  if (deployment.network !== pins.network) {
    return `the service describes the ${deployment.network} network, but this build trades on ${pins.network}`;
  }
  if (deployment.programId !== pins.programId) {
    return `the service describes program ${deployment.programId}, but this build trades on ${pins.programId}`;
  }
  const wrongMint = deployment.markets
    .filter((market) => pins.marketIds.includes(market.marketId))
    .find((market) => market.quoteToken.mint !== pins.usdcMint);
  if (wrongMint) {
    return `the service prices a market in token ${wrongMint.quoteToken.mint}, but this build trades only in ${pins.usdcMint}`;
  }
  return null;
}

/** A test build must never trade the real network under a test label. */
export function testBuildRefusal(deployment: DeploymentFacts): string | null {
  if (
    deployment.network === MAINNET_PINS.network ||
    deployment.programId === MAINNET_PINS.programId
  ) {
    return "the service describes the mainnet network, which only a mainnet build trades on";
  }
  return null;
}
