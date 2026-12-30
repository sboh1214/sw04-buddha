import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import { lockAdminRoles, schema, type Db } from '@buddha/db';
import {
  type AdminActionType,
  type AdminCalendarEvent,
  type CancelCalendarEventResult,
  type SaveCalendarEventBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp, strictlyAfter } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';

const {
  calendarEvents: events,
  calendarEventSources: sources,
  calendarEventAdmins: admins,
  allowedSources,
  profiles,
  categories,
} = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Fields = WithoutExpectedAccount<SaveCalendarEventBody>;

// Link order has no meaning. Compare sets in a stable order and instants at database precision.
function canonical(fields: Fields): Fields {
  return {
    ...fields,
    respondFrom: new Date(fields.respondFrom).toISOString(),
    startsAt: new Date(fields.startsAt).toISOString(),
    endsAt: new Date(fields.endsAt).toISOString(),
    sourceIds: [...fields.sourceIds].sort((a, b) => a - b),
    adminIds: [...fields.adminIds].sort(),
  };
}

function eventFields(event: AdminCalendarEvent): Fields {
  return canonical({
    title: event.title,
    categoryId: event.category.id,
    respondFrom: event.respondFrom,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    memo: event.memo,
    keywords: event.keywords,
    sourceIds: event.sources.map((source) => source.id),
    adminIds: event.admins.map((admin) => admin.id),
  });
}

function columns(fields: Fields, updatedBy: string, updatedAt: Date) {
  return {
    title: fields.title,
    categoryId: fields.categoryId,
    respondFrom: new Date(fields.respondFrom),
    startsAt: new Date(fields.startsAt),
    endsAt: new Date(fields.endsAt),
    memo: fields.memo,
    keywords: fields.keywords,
    updatedBy,
    updatedAt,
  };
}

/** Recheck the actor as well as the assignees. A revoke after AdminGuard must take effect. */
async function currentAdmins(
  tx: Tx,
  actor: string,
  assignees: string[] = [],
): Promise<Set<string>> {
  await lockAdminRoles(tx, 'shared');
  const rows = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(
        inArray(profiles.userId, [actor, ...assignees]),
        eq(profiles.role, 'admin'),
        isNull(profiles.closedAt),
      ),
    );
  const active = new Set(rows.map((row) => row.id));
  if (!active.has(actor)) throw new AppError('FORBIDDEN', { message: 'Admin only' });
  return active;
}

function checkAssignees(active: ReadonlySet<string>, assignees: string[]) {
  if (assignees.some((id) => !active.has(id))) {
    throw new AppError('VALIDATION_ERROR', {
      message: 'Every assignee must be a current admin',
      details: [{ path: ['adminIds'], message: 'must be current admins' }],
    });
  }
}

// Both lists keep their rows when hidden or switched off. Assignment grants no collection rights.
async function checkReferences(tx: Tx, { categoryId, sourceIds }: Fields): Promise<void> {
  const [category] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, categoryId));
  if (!category) {
    throw new AppError('NOT_FOUND', {
      message: 'Category not found',
      details: [{ path: ['categoryId'], message: 'not found' }],
    });
  }
  if (sourceIds.length === 0) return;
  const found = await tx
    .select({ id: allowedSources.id })
    .from(allowedSources)
    .where(inArray(allowedSources.id, sourceIds));
  if (found.length !== sourceIds.length) {
    throw new AppError('NOT_FOUND', {
      message: 'Source not found',
      details: [{ path: ['sourceIds'], message: 'not found' }],
    });
  }
}

async function writeLinks(tx: Tx, eventId: string, next: Fields, previous?: Fields) {
  if (!isDeepStrictEqual(previous?.sourceIds, next.sourceIds)) {
    if (previous) await tx.delete(sources).where(eq(sources.eventId, eventId));
    if (next.sourceIds.length) {
      await tx.insert(sources).values(next.sourceIds.map((sourceId) => ({ eventId, sourceId })));
    }
  }
  if (!isDeepStrictEqual(previous?.adminIds, next.adminIds)) {
    if (previous) await tx.delete(admins).where(eq(admins.eventId, eventId));
    await tx.insert(admins).values(next.adminIds.map((adminId) => ({ eventId, adminId })));
  }
}

async function audit(
  tx: Tx,
  adminId: string,
  type: Extract<AdminActionType, `calendar_event_${string}`>,
  targetId: string,
  createdAt: Date,
  payload: Record<string, unknown>,
) {
  await tx.insert(schema.adminActions).values({
    type,
    adminId,
    targetType: 'calendar_event',
    targetId,
    createdAt,
    payload,
  });
}

// Read each relation once, without multiplying sources by admins. A list uses one snapshot.
async function readEvents(tx: Tx, id?: string): Promise<AdminCalendarEvent[]> {
  const scope = and(isNull(events.cancelledAt), id === undefined ? undefined : eq(events.id, id));
  const rows = await tx
    .select({ event: events, nameKo: categories.nameKo, nickname: profiles.nickname })
    .from(events)
    .innerJoin(categories, eq(categories.id, events.categoryId))
    .leftJoin(profiles, eq(profiles.userId, events.updatedBy))
    .where(scope)
    .orderBy(asc(events.startsAt), asc(events.id));
  if (!rows.length) return [];
  const byId = new Map<string, AdminCalendarEvent>();
  for (const { event, nameKo, nickname } of rows) {
    byId.set(event.id, {
      id: event.id,
      title: event.title,
      category: { id: event.categoryId, nameKo },
      respondFrom: event.respondFrom.toISOString(),
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
      memo: event.memo,
      keywords: event.keywords,
      sources: [],
      admins: [],
      updatedBy: { id: event.updatedBy, nickname },
      updatedAt: event.updatedAt.toISOString(),
    });
  }
  const linked = await tx
    .select({
      eventId: sources.eventId,
      id: allowedSources.id,
      name: allowedSources.name,
      domain: allowedSources.domain,
      enabled: allowedSources.enabled,
    })
    .from(sources)
    .innerJoin(events, eq(events.id, sources.eventId))
    .innerJoin(allowedSources, eq(allowedSources.id, sources.sourceId))
    .where(scope)
    .orderBy(asc(sources.eventId), asc(sources.sourceId));
  for (const { eventId, ...source } of linked) byId.get(eventId)!.sources.push(source);
  const assigned = await tx
    .select({
      eventId: admins.eventId,
      id: admins.adminId,
      nickname: profiles.nickname,
      role: profiles.role,
      closedAt: profiles.closedAt,
    })
    .from(admins)
    .innerJoin(events, eq(events.id, admins.eventId))
    .leftJoin(profiles, eq(profiles.userId, admins.adminId))
    .where(scope)
    .orderBy(asc(admins.eventId), asc(admins.adminId));
  for (const { eventId, role, closedAt, ...admin } of assigned) {
    byId.get(eventId)!.admins.push({ ...admin, active: role === 'admin' && closedAt === null });
  }
  return [...byId.values()];
}

async function readEvent(tx: Tx, id: string): Promise<AdminCalendarEvent> {
  const [event] = await readEvents(tx, id);
  if (!event) throw new AppError('NOT_FOUND', { message: 'Calendar event not found' });
  return event;
}

// Edits and cancellations serialize on this row. Compare the instant the editor actually saw
// after waiting for the previous writer, even on a no-op. strictlyAfter gives each edit a new one.
async function lockEvent(tx: Tx, id: string, expectedUpdatedAt: string): Promise<Date> {
  const [row] = await tx
    .select({ updatedAt: events.updatedAt })
    .from(events)
    .where(and(eq(events.id, id), isNull(events.cancelledAt)))
    .for('no key update');
  if (!row) throw new AppError('NOT_FOUND', { message: 'Calendar event not found' });
  if (row.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) {
    throw new AppError('CALENDAR_EDIT_CONFLICT', {
      message: 'The calendar event has changed since it was opened',
      details: { updatedAt: row.updatedAt.toISOString() },
    });
  }
  return row.updatedAt;
}

@Injectable()
export class CalendarAdminService {
  constructor(@Inject(DB) private readonly db: Db) {}

  list(): Promise<AdminCalendarEvent[]> {
    return this.db.transaction((tx) => readEvents(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  create(actor: string, fields: Fields): Promise<AdminCalendarEvent> {
    return this.db.transaction(async (tx) => {
      const after = canonical(fields);
      const active = await currentAdmins(tx, actor, after.adminIds);
      checkAssignees(active, after.adminIds);
      await checkReferences(tx, after);
      const now = await clockTimestamp(tx);
      const [row] = await tx
        .insert(events)
        .values({ ...columns(after, actor, now), createdAt: now })
        .returning({ id: events.id });
      const id = row!.id;
      await writeLinks(tx, id, after);
      await audit(tx, actor, 'calendar_event_create', id, now, { after });
      return readEvent(tx, id);
    });
  }

  update(
    actor: string,
    id: string,
    expectedUpdatedAt: string,
    fields: Fields,
  ): Promise<AdminCalendarEvent> {
    return this.db.transaction(async (tx) => {
      const after = canonical(fields);
      const active = await currentAdmins(tx, actor, after.adminIds);
      const lastEdit = await lockEvent(tx, id, expectedUpdatedAt);
      checkAssignees(active, after.adminIds);
      const current = await readEvent(tx, id);
      const before = eventFields(current);
      const changed = (Object.keys(after) as (keyof Fields)[]).filter(
        (key) => !isDeepStrictEqual(before[key], after[key]),
      );
      if (!changed.length) return current;
      await checkReferences(tx, after);
      const now = strictlyAfter(await clockTimestamp(tx), lastEdit);
      await tx
        .update(events)
        .set(columns(after, actor, now))
        .where(eq(events.id, id));
      await writeLinks(tx, id, after, before);
      await audit(tx, actor, 'calendar_event_update', id, now, {
        before: Object.fromEntries(changed.map((key) => [key, before[key]])),
        after: Object.fromEntries(changed.map((key) => [key, after[key]])),
      });
      return readEvent(tx, id);
    });
  }

  cancel(actor: string, id: string, expectedUpdatedAt: string): Promise<CancelCalendarEventResult> {
    return this.db.transaction(async (tx) => {
      await currentAdmins(tx, actor);
      const lastEdit = await lockEvent(tx, id, expectedUpdatedAt);
      const now = strictlyAfter(await clockTimestamp(tx), lastEdit);
      await tx
        .update(events)
        .set({ cancelledAt: now, updatedAt: now, updatedBy: actor })
        .where(eq(events.id, id));
      await audit(tx, actor, 'calendar_event_cancel', id, now, {
        before: { cancelledAt: null },
        after: { cancelledAt: now.toISOString() },
      });
      return { id };
    });
  }
}
