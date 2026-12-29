import { Inject, Injectable } from '@nestjs/common';
import { lockAdminRoles, schema, type Db } from '@buddha/db';
import {
  APPROVAL_KIND_MAX_LENGTH,
  APPROVAL_KIND_PATTERN,
  approvalReasonSchema,
  type ApprovalRefusal,
  type ApprovalStatus,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp, strictlyAfter } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** A request as stored: the request, then the decision (null while `pending` and once `retracted`). */
export interface ApprovalRequest {
  id: string;
  kind: string;
  targetType: string | null;
  targetId: string | null;
  payload: Record<string, unknown> | null;
  requestedBy: string;
  requestReason: string;
  requestedAt: Date;
  status: ApprovalStatus;
  decidedBy: string | null;
  decisionReason: string | null;
  decidedAt: Date | null;
  /** When its requester retracted it (`retracted`); null otherwise. */
  retractedAt: Date | null;
}

export interface ApprovalRequestInput {
  /** The work that waits (APPROVAL_KIND_PATTERN), named by its consumer. */
  kind: string;
  targetType?: string;
  targetId?: string;
  payload?: Record<string, unknown>;
  /** The requesting account; its route's AdminGuard already made sure it is an admin. */
  requestedBy: string;
  reason: string;
}

/** Why a decision is refused; a consumer's screen picks its copy by `details[0].message`. */
export function approvalNotAllowed(reason: ApprovalRefusal): AppError {
  const messages: Record<ApprovalRefusal, string> = {
    decided: 'The request was decided already',
    retracted: 'The request was retracted by its requester',
    not_requester: 'Only the requester can retract the request',
  };
  return new AppError('APPROVAL_NOT_ALLOWED', {
    message: messages[reason],
    details: [{ path: ['request'], message: reason }],
  });
}

/** A decided or retracted request cannot become eligible while a
 * decision waits for other locks. A null result must be rechecked under
 * the request lock, together with the decision maker's current role. */
export function approvalDecisionRefusal(
  request: Pick<ApprovalRequest, 'status'>,
): ApprovalRefusal | null {
  if (request.status === 'retracted') return 'retracted';
  if (request.status !== 'pending') return 'decided';
  return null;
}

/** VALIDATION_ERROR naming `reason`, as the validation pipe would. */
function parseReason(reason: string): string {
  const parsed = approvalReasonSchema.safeParse(reason);
  if (parsed.success) return parsed.data;
  throw new AppError('VALIDATION_ERROR', {
    message: 'Request validation failed',
    details: parsed.error.issues.map((issue) => ({ path: ['reason'], message: issue.message })),
  });
}

/**
 * Records approval requests and their decisions. Any admin may decide a request, the one who made
 * it included. Each decision rechecks the admin role and records the actor, time (database clock)
 * and reason.
 *
 * Each consumer defines its kinds, the work on approval, expiry and retraction. Consumers pass
 * their transaction (`executor`) to commit the approved work with the decision; these methods then
 * run in a savepoint of that transaction. A consumer whose work is one action on the screen calls
 * `requestAndApprove`.
 */
@Injectable()
export class ApprovalService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Records a pending request. `kind` is a programming contract, so a bad one throws plainly. */
  async request(
    input: ApprovalRequestInput,
    executor: Db | Tx = this.db,
  ): Promise<ApprovalRequest> {
    if (input.kind.length > APPROVAL_KIND_MAX_LENGTH || !APPROVAL_KIND_PATTERN.test(input.kind)) {
      throw new Error(`approval kind '${input.kind}' must match ${String(APPROVAL_KIND_PATTERN)}`);
    }
    const reason = parseReason(input.reason);
    return executor.transaction(async (tx) => {
      const requestedAt = await clockTimestamp(tx);
      const [row] = await tx
        .insert(schema.approvalRequests)
        .values({
          kind: input.kind,
          targetType: input.targetType ?? null,
          targetId: input.targetId ?? null,
          payload: input.payload ?? null,
          requestedBy: input.requestedBy,
          requestReason: reason,
          requestedAt,
        })
        .returning();
      if (!row) throw new AppError('INTERNAL', { message: 'Approval request insert failed' });
      return row;
    });
  }

  /**
   * Request and approval by the same admin with the same reason, for work that is one action: no
   * request stays pending. Call it in the transaction that does the work.
   */
  async requestAndApprove(input: ApprovalRequestInput, executor: Tx): Promise<ApprovalRequest> {
    const request = await this.request(input, executor);
    return this.approve(input.requestedBy, request.id, input.reason, executor);
  }

  /** One request, or NOT_FOUND. */
  async get(id: string, executor: Db | Tx = this.db): Promise<ApprovalRequest> {
    const [row] = await executor
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.id, id))
      .limit(1);
    if (!row) throw new AppError('NOT_FOUND', { message: 'Approval request not found' });
    return row;
  }

  /** `pending` → `approved` by `deciderId`, with a reason; see `decide`. */
  approve(
    deciderId: string,
    id: string,
    reason: string,
    executor: Db | Tx = this.db,
  ): Promise<ApprovalRequest> {
    return this.decide(deciderId, id, 'approved', reason, executor);
  }

  /** `pending` → `rejected` by `deciderId`, with a reason; see `decide`. */
  reject(
    deciderId: string,
    id: string,
    reason: string,
    executor: Db | Tx = this.db,
  ): Promise<ApprovalRequest> {
    return this.decide(deciderId, id, 'rejected', reason, executor);
  }

  /**
   * `pending` → `retracted` by its requester, before any decision (a consumer's choice): no
   * decision, no reason — the record is who asked and when it was retracted, strictly after the
   * request. Under the shared admin-roles lock, as a decision: FORBIDDEN unless the requester holds
   * the admin role NOW, NOT_FOUND for no such request, APPROVAL_NOT_ALLOWED `not_requester` for
   * anyone else, `retracted` when retracted already and `decided` when decided (the row is locked,
   * so of a retraction and a decision at once the second finds the first).
   */
  retract(requesterId: string, id: string, executor: Db | Tx = this.db): Promise<ApprovalRequest> {
    return executor.transaction(async (tx) => {
      await this.assertAdmin(tx, requesterId);
      const request = await this.lockRequest(tx, id);
      if (request.requestedBy !== requesterId) throw approvalNotAllowed('not_requester');
      if (request.status === 'retracted') throw approvalNotAllowed('retracted');
      if (request.status !== 'pending') throw approvalNotAllowed('decided');
      const retractedAt = strictlyAfter(await clockTimestamp(tx), request.requestedAt);
      const [row] = await tx
        .update(schema.approvalRequests)
        .set({ status: 'retracted', retractedAt })
        .where(eq(schema.approvalRequests.id, id))
        .returning();
      if (!row) throw new AppError('INTERNAL', { message: 'Approval retraction update failed' });
      return row;
    });
  }

  /**
   * The decision, under the shared admin-roles lock so the decider's role cannot be revoked
   * between the check and the commit: FORBIDDEN unless the decider holds the admin role NOW,
   * NOT_FOUND for no such request, APPROVAL_NOT_ALLOWED `retracted` when its requester retracted
   * it and `decided` when it was decided (the row is locked, so of two decisions at once the second
   * finds the first). The decision is timed strictly after its request.
   */
  private async decide(
    deciderId: string,
    id: string,
    status: 'approved' | 'rejected',
    reason: string,
    executor: Db | Tx,
  ): Promise<ApprovalRequest> {
    const decisionReason = parseReason(reason);
    return executor.transaction(async (tx) => {
      const request = await this.lockForDecision(tx, id, deciderId);

      // Strictly after the request, even should the clock have stepped back since it was made.
      const decidedAt = strictlyAfter(await clockTimestamp(tx), request.requestedAt);
      const [row] = await tx
        .update(schema.approvalRequests)
        .set({ status, decidedBy: deciderId, decisionReason, decidedAt })
        .where(eq(schema.approvalRequests.id, id))
        .returning();
      if (!row) throw new AppError('INTERNAL', { message: 'Approval decision update failed' });
      return row;
    });
  }

  /**
   * The shared admin-roles lock, then FORBIDDEN unless `accountId` holds the admin role now — read
   * under the lock, so no grant or revoke changes it before the commit.
   */
  private async assertAdmin(tx: Tx, accountId: string): Promise<void> {
    await lockAdminRoles(tx, 'shared');
    const [account] = await tx
      .select({ role: schema.profiles.role })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, accountId))
      .limit(1);
    if (account?.role !== 'admin') throw new AppError('FORBIDDEN', { message: 'Admin only' });
  }

  /** Recheck actor and request together before reporting a domain
   * refusal. A concurrent decision or retraction takes precedence. */
  async lockForDecision(tx: Tx, id: string, deciderId: string) {
    await this.assertAdmin(tx, deciderId);
    const request = await this.lockRequest(tx, id);
    const refusal = approvalDecisionRefusal(request);
    if (refusal) throw approvalNotAllowed(refusal);
    return request;
  }

  /** The request, locked FOR UPDATE, or NOT_FOUND. */
  private async lockRequest(tx: Tx, id: string): Promise<ApprovalRequest> {
    const [request] = await tx
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.id, id))
      .limit(1)
      .for('update');
    if (!request) throw new AppError('NOT_FOUND', { message: 'Approval request not found' });
    return request;
  }
}
