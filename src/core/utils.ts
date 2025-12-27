/**
 * Core utility functions
 */

/**
 * Truncate price to 2 decimal places
 * Examples:
 * - 0.0032 → 0.00
 * - 0.0321 → 0.03
 * - 2900.123 → 2900.12
 * @param price - Price to truncate
 * @returns Truncated price with 2 decimal places
 */
export function truncatePrice(price: number): number {
  return Math.trunc(price * 100) / 100;
}

