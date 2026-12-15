import { formatCoin } from '@buddha/shared';

/** Public YES market price (and its NO complement) in whole Coin per contract.
 * The reported number already uses Coin units, including zero on a chart axis. */
export function marketPriceCoin(value: number): string {
  return formatCoin(value);
}
