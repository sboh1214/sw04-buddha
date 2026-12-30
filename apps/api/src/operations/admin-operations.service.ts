import { Inject, Injectable } from '@nestjs/common';
import {
  lockAdminRoles,
  readDailyOperationsCounts,
  schema,
  readOperationsAwaitingJudgements,
  readOperationsClosingMarkets,
  readOperationsFailures,
  type Db,
} from '@buddha/db';
import {
  type AdminAwaitingJudgementMarketPage,
  type AdminClosingMarketPage,
  type AdminDailyCheck,
  type AdminDailyOperations,
  kstDateOf,
  type AdminOperationsClosingQuery,
  type AdminOperationsFailurePage,
  type AdminOperationsFailuresQuery,
  type AdminOperationsJudgementsQuery,
} from '@buddha/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { fieldError, type Tx } from '../markets/market-item-rules.js';

const { adminActions, profiles } = schema;
const checkAction = 'operations_daily_check';
const checkTarget = 'operations_day';

async function completedCheck(tx: Tx, day: string): Promise<AdminDailyCheck | null> {
  const [row] = await tx
    .select({ checkedAt: adminActions.createdAt, checkedBy: adminActions.adminId })
    .from(adminActions)
    .where(
      and(
        eq(adminActions.type, checkAction),
        eq(adminActions.targetType, checkTarget),
        eq(adminActions.targetId, day),
      ),
    )
    .orderBy(adminActions.createdAt, adminActions.id)
    .limit(1);
  return row ? { day, checkedAt: row.checkedAt.toISOString(), checkedBy: row.checkedBy } : null;
}

/**
 * 운영 대기열's three lists (#145, ADR-0163): 마감 예정 (145-1), 판정 대기·지연 (145-2, 145-11,
 * 145-17) and 정산 실패 with 처리 멈춤 and 봇 자금 회수 실패 (145-4, 145-8, 145-15). Each is one
 * statement of @buddha/db in its own REPEATABLE READ, READ ONLY transaction (operations-queues.ts):
 * a list only reads, so a scheduled judgement, a next review or a long-delay deadline passing while
 * an operator looks changes no status and no result (AC 3). Already in DTO shape.
 */
@Injectable()
export class AdminOperationsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  today(): Promise<AdminDailyOperations> {
    return this.db.transaction(
      async (tx) => {
        const at = await clockTimestamp(tx);
        const day = kstDateOf(at);
        return {
          day,
          asOf: at.toISOString(),
          check: await completedCheck(tx, day),
          ...(await readDailyOperationsCounts(tx, at)),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  completeDay(adminId: string, expectedDay: string): Promise<AdminDailyCheck> {
    return this.db.transaction(async (tx) => {
      // One shared check, even on simultaneous submissions from two admins.
      // Read the day after waiting so yesterday's screen never completes today.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('buddha:operations_daily_check'), 1)`,
      );
      await lockAdminRoles(tx, 'shared');
      const [actor] = await tx
        .select({ id: profiles.userId })
        .from(profiles)
        .where(
          and(eq(profiles.userId, adminId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)),
        )
        .for('share');
      if (!actor) throw new AppError('FORBIDDEN', { message: 'Admin only' });
      const at = await clockTimestamp(tx);
      const day = kstDateOf(at);
      if (expectedDay !== day)
        throw fieldError('expectedDay', 'Refresh today’s checklist', 'stale');
      const previous = await completedCheck(tx, day);
      if (previous) return previous;
      await tx.insert(adminActions).values({
        adminId,
        type: checkAction,
        targetType: checkTarget,
        targetId: day,
        createdAt: at,
        payload: { day },
      });
      return { day, checkedAt: at.toISOString(), checkedBy: adminId };
    });
  }

  closing(query: AdminOperationsClosingQuery): Promise<AdminClosingMarketPage> {
    return readOperationsClosingMarkets(this.db, query);
  }

  judgements(
    adminId: string,
    query: AdminOperationsJudgementsQuery,
  ): Promise<AdminAwaitingJudgementMarketPage> {
    return readOperationsAwaitingJudgements(this.db, adminId, query);
  }

  failures(query: AdminOperationsFailuresQuery): Promise<AdminOperationsFailurePage> {
    return readOperationsFailures(this.db, query);
  }
}
