import { Keypair, type PublicKey } from "@solana/web3.js";
import { createOrderSeed, loadOrderSeed } from "../rollup/orderSeedStore";

/** Where seeds are kept: one per name, written durably before it is returned. */
export interface SeedPort {
  load(name: string): Promise<Uint8Array | null>;
  create(name: string): Promise<Uint8Array>;
}

const browserSeeds: SeedPort = { load: loadOrderSeed, create: createOrderSeed };

/** The first key keeps its original name, so keys stored before rotation existed are generation 0. */
const nameFor = (owner: string, generation = 0) =>
  generation === 0 ? `deposit-key:${owner}` : `deposit-key:${owner}:${generation}`;

/** Every stored generation of the owner's deposit key, oldest first. Empty when none was made. */
async function storedKeys(owner: string, seeds: SeedPort): Promise<Keypair[]> {
  const keys: Keypair[] = [];
  for (let generation = 0; ; generation++) {
    const seed = await seeds.load(nameFor(owner, generation));
    if (!seed) return keys;
    keys.push(Keypair.fromSeed(seed));
  }
}

/**
 * The owner's deposit key on this browser: the newest stored one, or a new one
 * that is committed to storage before it is returned, so no wallet prompt and
 * no transfer ever begins with a key that a reload could lose. It is kept the
 * way the order seed is, wrapped under a key the browser cannot export, and it
 * lasts: the rollup accounts it needs are made once, on the first deposit.
 */
export async function loadOrCreateDepositKey(
  owner: string,
  seeds: SeedPort = browserSeeds,
): Promise<Keypair> {
  const keys = await storedKeys(owner, seeds);
  if (keys.length > 0) return keys[keys.length - 1];
  return Keypair.fromSeed(await seeds.create(nameFor(owner)));
}

/**
 * A deposit key the owner has had, current or earlier, found by its public
 * key, so a record that names a key since replaced can still be carried on or
 * returned. Null when no stored key matches.
 */
export async function loadDepositKeyByPublicKey(
  owner: string,
  publicKey: PublicKey | string,
  seeds: SeedPort = browserSeeds,
): Promise<Keypair | null> {
  const wanted = typeof publicKey === "string" ? publicKey : publicKey.toBase58();
  const keys = await storedKeys(owner, seeds);
  return keys.find((key) => key.publicKey.toBase58() === wanted) ?? null;
}

/**
 * Makes the next deposit key, committed to storage before it is returned, and
 * leaves every earlier key stored: records that name them still need them.
 */
export async function rotateDepositKey(
  owner: string,
  seeds: SeedPort = browserSeeds,
): Promise<Keypair> {
  const keys = await storedKeys(owner, seeds);
  if (keys.length === 0) return loadOrCreateDepositKey(owner, seeds);
  return Keypair.fromSeed(await seeds.create(nameFor(owner, keys.length)));
}
