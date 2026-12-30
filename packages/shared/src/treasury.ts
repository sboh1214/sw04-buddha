import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { coinAmountInputSchema, coinAmountSchema } from './api/coin-amount.js';
import { approvalReasonSchema } from './approvals.js';
import { MAX_COIN_AMOUNT } from './constants.js';
import { expectedAccountBodySchema } from './expected-account.js';

export const TREASURY_ISSUE_APPROVAL_KIND = 'treasury_issue';
const numericId = z.string().regex(/^[1-9]\d*$/);
const positiveCoin = coinAmountInputSchema.refine(
  (value) => value > 0n && value <= MAX_COIN_AMOUNT,
  'must be positive and no greater than MAX_COIN_AMOUNT',
);

/** One admin's issuance: applied at once, once per `Idempotency-Key`. */
export const issueTreasuryBodySchema = expectedAccountBodySchema
  .extend({
    amountCoin: positiveCoin,
    reason: approvalReasonSchema,
  })
  .strict()
  .meta({ id: 'IssueTreasuryBody' });
export type IssueTreasuryBody = z.infer<typeof issueTreasuryBodySchema>;

export const adminTreasurySchema = z
  .object({
    accountId: numericId.nullable(),
    status: z.enum(['uninitialized', 'ready', 'inconsistent']),
    availableCoin: coinAmountSchema.nullable(),
    lockedCoin: coinAmountSchema.nullable(),
    ledgerCoin: coinAmountSchema.nullable(),
    issuedCoin: coinAmountSchema,
  })
  .meta({ id: 'AdminTreasury' });
export type AdminTreasury = z.infer<typeof adminTreasurySchema>;

/** One issuance; its id is its approval's. */
export const treasuryIssuanceSchema = z
  .object({
    id: z.uuid(),
    amountCoin: coinAmountSchema,
    ledgerEntryId: numericId,
    issuedAt: z.iso.datetime(),
    issuedBy: adminAccountActorSchema,
    reason: z.string(),
  })
  .meta({ id: 'TreasuryIssuance' });
export type TreasuryIssuance = z.infer<typeof treasuryIssuanceSchema>;
export const treasuryIssueWriteSchema = z
  .object({
    treasury: adminTreasurySchema,
    issuance: treasuryIssuanceSchema,
  })
  .meta({ id: 'TreasuryIssueWrite' });
export type TreasuryIssueWrite = z.infer<typeof treasuryIssueWriteSchema>;
