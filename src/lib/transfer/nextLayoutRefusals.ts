import { NEXT_PROGRAM_ERROR } from "../rollup/nextRefusals";
import { programNumberOf } from "../rollup/refusals";

const E = NEXT_PROGRAM_ERROR;

const DEPOSIT_WHY: Readonly<Record<number, string>> = {
  [E.featureGateClosed]: "The exchange takes no deposits into accounts right now.",
  [E.pauseNotSettled]: "The exchange is settling funding after a pause and takes no deposits yet.",
  [E.principalUnnamed]: "The exchange changed a setting while this deposit was on its way.",
};

/** Why the next layout did not credit a deposit, by its transaction's code; null for a code it does not give. */
export function nextDepositWhy(code: number | null): string | null {
  const number = programNumberOf(code);
  return number === null ? null : (DEPOSIT_WHY[number] ?? null);
}
