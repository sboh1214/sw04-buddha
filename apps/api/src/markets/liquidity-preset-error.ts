import { LiquidityPresetError } from '@buddha/db';
import { AppError } from '../common/errors/app-error.js';
import { fieldError } from './market-item-rules.js';

export function presetRefusal(error: unknown): never {
  if (!(error instanceof LiquidityPresetError)) throw error;
  if (error.code === 'forbidden') throw new AppError('FORBIDDEN');
  if (error.code === 'not_found') throw new AppError('NOT_FOUND');
  const field =
    error.code === 'duplicate'
      ? 'name'
      : error.code === 'mixed' || error.code === 'unchanged' || error.code === 'invalid'
        ? 'settings'
        : 'preset';
  throw fieldError(field, 'The liquidity preset change is not available', error.code);
}
