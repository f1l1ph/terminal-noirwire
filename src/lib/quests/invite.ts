import type { KeyValueStore } from "../wallet/index";
import type { QuestStatus } from "./device";

const INVITED_KEY = "noirwire-terminal-quests-invited";
export const DISMISSED_KEY = "noirwire-terminal-quests-dismissed";

export function recordInvite(storage: KeyValueStore, search: string): void {
  try {
    if (new URLSearchParams(search).get("from") !== "quests") return;
    storage.setItem(INVITED_KEY, "1");
    storage.removeItem(DISMISSED_KEY);
  } catch {
    return;
  }
}

export function inviteDismissed(storage: KeyValueStore): boolean {
  try {
    return storage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return true;
  }
}

export const QUEST_INVITE_PAUSED: boolean = true;

export function shouldOpenQuestDialog({
  dismissed,
  status,
  paused = QUEST_INVITE_PAUSED,
}: {
  dismissed: boolean;
  status: QuestStatus;
  paused?: boolean;
}): boolean {
  return !paused && !dismissed && status !== "on";
}

export const QUEST_STEPS = [
  "Connect your wallet",
  "Turn on quest points (one signature)",
  "Deposit $10 or more of USDC",
  "Make a trade of $10 or more",
] as const;

/** The smallest collateral the quest counts: a $10 deposit lands a little under 10 after the fees. */
export const QUEST_DEPOSIT_COUNTED_MIN_USDC = 9;

/** Whether the deposited collateral meets the quest's deposit; null until the account has been read. */
export function fundedForQuest(depositedUsdc: string | null): boolean | null {
  if (depositedUsdc === null) return null;
  return Number(depositedUsdc) >= QUEST_DEPOSIT_COUNTED_MIN_USDC;
}

/** The quest step the visitor is on: a funded account skips the deposit, an unknown balance stays on it. */
export function currentQuestStep({
  connected,
  earning,
  funded,
}: {
  connected: boolean;
  earning: boolean;
  funded: boolean | null;
}): number {
  if (!connected) return 0;
  if (!earning) return 1;
  return funded === true ? 3 : 2;
}

export function dismissInvite(storage: KeyValueStore): void {
  try {
    storage.setItem(DISMISSED_KEY, "1");
  } catch {
    return;
  }
}
