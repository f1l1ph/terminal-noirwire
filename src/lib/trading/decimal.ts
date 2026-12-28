/**
 * All order math (margin, fees, liquidation estimate, tick/lot checks) runs
 * on bigint, never on floating point. Every decimal string the venue or the
 * trader types is converted to a fixed-point bigint at this one internal
 * scale before any arithmetic, and converted back only for display.
 */
export const FIXED_POINT_SCALE = 1_000_000_000n;

/** One cent of the quote asset, fixed-point. */
export const CENT = FIXED_POINT_SCALE / 100n;

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

export function toFixedPoint(decimalString: string): bigint {
  const trimmed = decimalString.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) {
    throw new Error(`Not a decimal number: "${decimalString}"`);
  }
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole, fraction = ""] = unsigned.split(".");
  const fractionDigits = 9;
  const paddedFraction = (fraction + "0".repeat(fractionDigits)).slice(0, fractionDigits);
  const combined = BigInt(whole) * FIXED_POINT_SCALE + BigInt(paddedFraction || "0");
  return negative ? -combined : combined;
}

/** A decimal string as fixed-point, or null when it is not a decimal number. */
export function parseFixed(decimalString: string): bigint | null {
  try {
    return toFixedPoint(decimalString);
  } catch {
    return null;
  }
}

export function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/** `numerator / denominator` rounded toward minus infinity. */
export function floorDiv(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return numerator % denominator !== 0n && numerator < 0n !== denominator < 0n
    ? quotient - 1n
    : quotient;
}

/** `numerator / denominator` rounded toward plus infinity. */
export function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return -floorDiv(-numerator, denominator);
}

/** A decimal string without its sign, kept as typed: a tiny size never passes through a floating-point number, so it never turns into "1e-7". */
export function withoutSign(decimalString: string): string {
  return decimalString.trim().replace(/^[-+]/, "");
}

export function fromFixedPoint(value: bigint, displayDecimals: number): string {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const whole = magnitude / FIXED_POINT_SCALE;
  const fraction = magnitude % FIXED_POINT_SCALE;
  const fractionStr = fraction.toString().padStart(9, "0").slice(0, Math.max(displayDecimals, 0));
  const roundedFraction = displayDecimals >= 9 ? fraction.toString().padStart(9, "0") : fractionStr;
  const sign = negative && (whole !== 0n || magnitude !== 0n) ? "-" : "";
  if (displayDecimals <= 0) return `${sign}${whole}`;
  return `${sign}${whole}.${roundedFraction.padEnd(displayDecimals, "0")}`;
}

export function mulFixedPoint(a: bigint, b: bigint): bigint {
  return (a * b) / FIXED_POINT_SCALE;
}

export function divFixedPoint(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error("Division by zero");
  return (a * FIXED_POINT_SCALE) / b;
}

export function floorToTick(value: bigint, tick: bigint): bigint {
  return tick > 0n ? value - (value % tick) : value;
}

export function ceilToTick(value: bigint, tick: bigint): bigint {
  const floored = floorToTick(value, tick);
  return floored === value ? value : floored + tick;
}

export const BPS_SCALE = 10_000n;

export function bpsOfFixedPoint(amount: bigint, bps: number): bigint {
  return (amount * BigInt(Math.round(bps))) / BPS_SCALE;
}
