import { schema, type Db } from '@buddha/db';
import { seriesPlanText } from '@buddha/shared';
import { fieldError } from '../markets/market-item-rules.js';
import type {
  DecideSeriesPlanInputBody,
  SeriesPlanInput,
  WithoutExpectedAccount,
} from '@buddha/shared';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp, strictlyAfter } from '../infra/db/clock.js';

const { calendarEvents: events, seriesPlanApprovals: approvals, themes } = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Decision = WithoutExpectedAccount<DecideSeriesPlanInputBody>;
type Snapshot = Pick<
  typeof approvals.$inferSelect,
  'kind' | 'targetId' | 'title' | 'updatedAt' | 'startsAt' | 'endsAt'
>;
const themeFields = { targetId: themes.id, title: themes.name, updatedAt: themes.updatedAt };
const eventFields = {
  targetId: events.id,
  title: events.title,
  updatedAt: events.updatedAt,
  startsAt: events.startsAt,
  endsAt: events.endsAt,
};

// A prior revocation is part of the version even when there is currently no grant.
// A stale form from before approval and withdrawal cannot grant permission again.
async function approvalState(tx: Tx, filter?: SQL) {
  const active = await tx
    .select({
      id: approvals.id,
      kind: approvals.kind,
      targetId: approvals.targetId,
      createdAt: approvals.createdAt,
    })
    .from(approvals)
    .where(and(filter, isNull(approvals.revokedAt)));
  const past = await tx
    .selectDistinctOn([approvals.kind, approvals.targetId], {
      kind: approvals.kind,
      targetId: approvals.targetId,
      id: approvals.id,
      revokedAt: approvals.revokedAt,
    })
    .from(approvals)
    .where(and(filter, isNotNull(approvals.revokedAt)))
    .orderBy(
      approvals.kind,
      approvals.targetId,
      desc(approvals.revokedAt),
      desc(approvals.createdAt),
      desc(approvals.id),
    );
  const key = (row: Pick<Snapshot, 'kind' | 'targetId'>) => row.kind + '/' + row.targetId;
  const current = new Map(active.map((row) => [key(row), row]));
  const previous = new Map(past.map((row) => [key(row), row]));
  return (source: Snapshot) => {
    const grant = current.get(key(source));
    const revoked = previous.get(key(source));
    const input: SeriesPlanInput = {
      kind: source.kind,
      targetId: source.targetId,
      title: source.title,
      updatedAt: source.updatedAt.toISOString(),
      startsAt: source.startsAt?.toISOString() ?? null,
      endsAt: source.endsAt?.toISOString() ?? null,
      approvalId: grant?.id ?? null,
      lastRevokedId: revoked?.id ?? null,
    };
    return { input, grant, revoked };
  };
}

export async function readSeriesPlanInputs(tx: Tx): Promise<SeriesPlanInput[]> {
  const project = await approvalState(tx);
  const names = await tx.select(themeFields).from(themes).orderBy(asc(themes.name), asc(themes.id));
  const approved = tx
    .select({ id: approvals.targetId })
    .from(approvals)
    .where(and(eq(approvals.kind, 'event'), isNull(approvals.revokedAt)));
  const calendar = await tx
    .select(eventFields)
    .from(events)
    .where(
      or(
        and(isNull(events.cancelledAt), gt(events.endsAt, await clockTimestamp(tx))),
        inArray(events.id, approved),
      ),
    )
    .orderBy(asc(events.startsAt), asc(events.id));
  return [
    ...names.map((row) => project({ kind: 'theme', ...row, startsAt: null, endsAt: null }).input),
    ...calendar.map((row) => project({ kind: 'event', ...row }).input),
  ];
}

async function lockTarget(tx: Tx, kind: Snapshot['kind'], id: string): Promise<Snapshot> {
  if (kind === 'theme') {
    const [row] = await tx.select(themeFields).from(themes).where(eq(themes.id, id)).for('update');
    if (!row) throw new AppError('NOT_FOUND', { message: 'Theme not found' });
    return { kind, ...row, startsAt: null, endsAt: null };
  }
  const [row] = await tx
    .select(eventFields)
    .from(events)
    .where(and(eq(events.id, id), isNull(events.cancelledAt)))
    .for('update');
  if (!row) throw new AppError('NOT_FOUND', { message: 'Calendar event not found' });
  return { kind, ...row };
}

export async function decideSeriesPlanInput(
  tx: Tx,
  adminId: string,
  body: Decision,
): Promise<SeriesPlanInput> {
  const { decision, ...seen } = body;
  const { kind, targetId } = seen;
  // Both edits and revocations serialize on the source before reading the grant.
  const source = await lockTarget(tx, kind, targetId);
  const project = await approvalState(
    tx,
    and(eq(approvals.kind, kind), eq(approvals.targetId, targetId)),
  );
  const { input, grant, revoked } = project(source);
  const now = strictlyAfter(await clockTimestamp(tx), grant?.createdAt ?? revoked?.revokedAt);
  if (
    !isDeepStrictEqual(input, seen) ||
    (decision === 'revoke') !== Boolean(grant) ||
    (!grant && source.endsAt && source.endsAt <= now)
  ) {
    throw new AppError('SERIES_CONFLICT', {
      message: 'The planning input or its approval has changed',
    });
  }
  let approvalId: string;
  if (grant) {
    approvalId = grant.id;
    await tx.update(approvals).set({ revokedAt: now }).where(eq(approvals.id, grant.id));
  } else {
    if (!seriesPlanText.safeParse(source.title).success) {
      throw fieldError(
        'title',
        'Ineligible planning input',
        'Check for contacts, links, credentials or sports',
      );
    }
    // Save the locked values from the database. Calendar notes and theme descriptions stay local.
    const [created] = await tx
      .insert(approvals)
      .values({ ...source, approvedBy: adminId, createdAt: now })
      .returning({ id: approvals.id });
    approvalId = created!.id;
  }
  await tx.insert(schema.adminActions).values({
    adminId,
    type: 'series_input_decide',
    targetType: kind === 'theme' ? 'theme' : 'calendar_event',
    targetId,
    payload: { kind, decision, approvalId, updatedAt: input.updatedAt },
    createdAt: now,
  });
  return grant
    ? { ...input, approvalId: null, lastRevokedId: approvalId }
    : { ...input, approvalId };
}
