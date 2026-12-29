import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { cursorQuerySchema } from './api/pagination.js';
import { approvalReasonSchema } from './approvals.js';
import { marketStatusSchema } from './enums.js';
import { expectedAccountBodySchema } from './expected-account.js';
import {
  reconciliationHoldSchema,
  reconciliationResultSchema,
  reconciliationTargetSchema,
} from './reconciliation.js';

/** Database identifiers use decimal strings at the boundary and safe integers internally. */
export const reconciliationNumericIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)), 'Identifier is too large');

export const runReconciliationBodySchema = expectedAccountBodySchema
  .extend({
    target: reconciliationTargetSchema.refine(
      (target) => !('accountId' in target) || Number.isSafeInteger(Number(target.accountId)),
      'Identifier is too large',
    ),
  })
  .meta({ id: 'RunReconciliationBody' });
export type RunReconciliationBody = z.infer<typeof runReconciliationBodySchema>;

export const reconciliationRunSchema = z
  .object({
    result: reconciliationResultSchema,
    hold: reconciliationHoldSchema.nullable(),
  })
  .meta({ id: 'ReconciliationRun' });
export type ReconciliationRun = z.infer<typeof reconciliationRunSchema>;

export const reconciliationResultsQuerySchema = cursorQuerySchema.extend({
  targetKey: z.string().min(1).max(200).optional(),
  /** 'false' keeps the mismatches alone, 'true' the passed results; both without it. */
  passed: z.enum(['true', 'false']).optional(),
});
export type ReconciliationResultsQuery = z.infer<typeof reconciliationResultsQuerySchema>;
export const reconciliationHoldsQuerySchema = cursorQuerySchema.extend({
  state: z.enum(['active', 'all']).default('active'),
  marketId: z.uuid().optional(),
  userId: z.string().min(1).max(200).optional(),
});
export type ReconciliationHoldsQuery = z.infer<typeof reconciliationHoldsQuerySchema>;

/** One admin's recheck and recovery; `failureResultId` is the failure the screen showed. */
export const recoverReconciliationHoldBodySchema = expectedAccountBodySchema
  .extend({
    failureResultId: reconciliationNumericIdSchema.nullable(),
    reason: approvalReasonSchema,
  })
  .meta({ id: 'RecoverReconciliationHoldBody' });
export type RecoverReconciliationHoldBody = z.infer<typeof recoverReconciliationHoldBodySchema>;

/** Who ended a hold and why; the fresh pass it needed is the target's result `resultId`. */
export const reconciliationRecoverySchema = z
  .object({
    resultId: z.string(),
    recoveredBy: adminAccountActorSchema,
    reason: z.string(),
    recoveredAt: z.iso.datetime(),
  })
  .meta({ id: 'ReconciliationRecovery' });
export type ReconciliationRecovery = z.infer<typeof reconciliationRecoverySchema>;

export const reconciliationHoldDetailSchema = z
  .object({
    hold: reconciliationHoldSchema,
    latestResult: reconciliationResultSchema.nullable(),
    recovery: reconciliationRecoverySchema.nullable(),
    market: z.object({ id: z.uuid(), title: z.string(), status: marketStatusSchema }).nullable(),
    user: adminAccountActorSchema.nullable(),
  })
  .meta({ id: 'ReconciliationHoldDetail' });
export type ReconciliationHoldDetail = z.infer<typeof reconciliationHoldDetailSchema>;
