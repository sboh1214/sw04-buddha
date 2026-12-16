import { Inject, Injectable } from '@nestjs/common';
import { readBetaActivity, readBetaRisk, readObservationMetrics, type Db } from '@buddha/db';
import {
  type AdminObservationMetrics,
  type AdminBetaMetrics,
  type AdminBetaMetricsQuery,
  kstDateOf,
  kstDatePlusDays,
  kstStartOfDate,
  kstWeekStartOf,
} from '@buddha/shared';
import { clockTimestamp } from '../infra/db/clock.js';
import { fieldError } from '../markets/market-item-rules.js';
import { DB } from '../infra/db/db.provider.js';

/**
 * 관측 지표 (#96, ADR-0169): the four weekly metrics — 첫 체결 전환, 정산 후 재참여, 유효 토론 and 신고
 * 처리 시간 — recomputed from the source tables on every read (95-8) in one REPEATABLE READ, READ
 * ONLY transaction of @buddha/db (observation-metrics.ts), the instant compared with being the
 * transaction's own `now()`. Service-wide counts and durations only (95-6, 95-10); already in DTO
 * shape. The only importer of `readObservationMetrics` outside packages/db (the controller test
 * pins it), so no member or public surface can read the module.
 */
@Injectable()
export class ObservationMetricsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  beta(query: AdminBetaMetricsQuery): Promise<AdminBetaMetrics> {
    return this.db.transaction(
      async (tx) => {
        const now = await clockTimestamp(tx);
        const today = kstDateOf(now);
        const { date = today, period = 'day' } = query;
        if (date > today) throw fieldError('date', 'Choose today or an earlier date', 'future');
        const anchor = kstStartOfDate(date);
        const from = period === 'week' ? kstWeekStartOf(anchor) : anchor;
        const startDay = kstDateOf(from);
        const endDay = kstDatePlusDays(startDay, period === 'week' ? 7 : 1);
        const to = new Date(Math.min(now.getTime(), kstStartOfDate(endDay).getTime()));
        return {
          period,
          date,
          from: from.toISOString(),
          to: to.toISOString(),
          asOf: now.toISOString(),
          activity: await readBetaActivity(tx, from, to),
          risk: await readBetaRisk(
            tx,
            startDay,
            kstDatePlusDays(kstDateOf(new Date(to.getTime() - 1)), 1),
          ),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  read(): Promise<AdminObservationMetrics> {
    return readObservationMetrics(this.db);
  }
}
