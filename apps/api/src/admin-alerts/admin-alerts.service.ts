import { Inject, Injectable } from '@nestjs/common';
import { adminAlertDeliveriesOf, schema, type Db } from '@buddha/db';
import {
  ADMIN_ALERT_GROUP_TYPES,
  type AdminAlert,
  type AdminAlertDelivery,
  type AdminAlertsQuery,
  decodeKeyset,
  encodeKeyset,
  kstStartOfDate,
} from '@buddha/shared';
import { and, desc, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { keysetPredicate } from '../common/keyset.js';
import { DB } from '../infra/db/db.provider.js';
import { type Page } from '../wallet/wallet.service.js';

@Injectable()
export class AdminAlertsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * The admin alerts, newest first (`(created_at, id)` descending, the row-comparison cursor),
   * each with its deliveries in account order: who, which channel, what became of it, attempts and
   * when it finished — no number, no address (ADR-0218).
   */
  async list({ cursor, limit, group, day }: AdminAlertsQuery): Promise<Page<AdminAlert>> {
    const { adminAlerts } = schema;
    // Keep the original cursor for the unfiltered inbox. Switching days or groups starts over.
    const scope = group && day ? `${group}:${day}:` : '';
    const keyset = decodeKeyset(
      cursor?.startsWith(scope) ? cursor.slice(scope.length) : undefined,
      'uuid',
    );
    const start = day && kstStartOfDate(day);
    const rows = await this.db
      .select()
      .from(adminAlerts)
      .where(
        and(
          group && start
            ? and(
                inArray(adminAlerts.type, [...ADMIN_ALERT_GROUP_TYPES[group]]),
                gte(adminAlerts.createdAt, start),
                lt(adminAlerts.createdAt, new Date(start.getTime() + 86_400_000)),
                lte(adminAlerts.createdAt, sql`statement_timestamp()`),
              )
            : undefined,
          keyset
            ? keysetPredicate(adminAlerts.createdAt, adminAlerts.id, keyset, 'uuid')
            : undefined,
        ),
      )
      .orderBy(desc(adminAlerts.createdAt), desc(adminAlerts.id))
      .limit(limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const byAlert = new Map<string, AdminAlertDelivery[]>();
    for (const row of await adminAlertDeliveriesOf(
      this.db,
      page.map((alert) => alert.id),
    )) {
      const list = byAlert.get(row.alertId) ?? [];
      list.push({
        recipient: { id: row.recipientId, nickname: row.nickname ?? null },
        channel: row.channel as AdminAlertDelivery['channel'],
        status: row.status as AdminAlertDelivery['status'],
        reason: (row.reason ?? null) as AdminAlertDelivery['reason'],
        attempts: row.attempts,
        finishedAt: row.finishedAt?.toISOString() ?? null,
      });
      byAlert.set(row.alertId, list);
    }
    const last = page.at(-1);
    return {
      items: page.map((alert) => ({
        id: alert.id,
        type: alert.type,
        eventKey: alert.eventKey,
        urgency: alert.urgency as AdminAlert['urgency'],
        params: alert.params,
        createdAt: alert.createdAt.toISOString(),
        deliveries: byAlert.get(alert.id) ?? [],
      })),
      nextCursor: hasMore && last ? scope + encodeKeyset(last) : null,
    };
  }
}
