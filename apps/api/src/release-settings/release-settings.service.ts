import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  applyMarketMakerLossBudgetChange,
  lockMakerTimingMarkets,
  reconcileMakerTimingMarkets,
  MarketMakerControlError,
  getReleaseSetting,
  readMarketMakerSettings,
  lockAdminRoles,
  invalidateMakerPlans,
  lockReleaseSettings,
  schema,
  storedReleaseSettingValue,
  TransactionBusyError,
  withTransactionRetry,
  type Db,
} from '@buddha/db';
import {
  awaitsLaunchValue,
  decodeKeyset,
  encodeKeyset,
  isReleaseSettingUnchanged,
  MARKET_MAKER_PLAN_SETTINGS,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
  MARKET_MAKER_TIMING_SETTINGS,
  parseReleaseSettingChange,
  RELEASE_SETTING_UNCHANGED_MESSAGE,
  releaseSettingChangePayloadSchema,
  releaseSettingState,
  releaseSettingValueJsonSchema,
  sameReleaseSettingJson,
  type ApplyLaunchValuesBody,
  type ReleaseSetting,
  type ReleaseSettingChange,
  type ReleaseSettingChangeBody,
  type ReleaseSettingChangePayload,
  type ReleaseSettingDefinition,
  type ReleaseSettingNotAllowedDetails,
  type ReleaseSettingReading,
  type ReleaseSettingsRegistry,
  type ReleaseSettingState,
  type ReleaseSettingStatus,
  type ReleaseSettingValue,
  type ResumeAllMarketMakersResult,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { keysetPredicate } from '../common/keyset.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { type Page } from '../wallet/wallet.service.js';
import { RELEASE_SETTINGS_REGISTRY } from './release-settings.registry.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';

const makerInputs = new Set<string>(MARKET_MAKER_PLAN_SETTINGS.map((d) => d.key));

const makerTimingKeys = new Set<string>(MARKET_MAKER_TIMING_SETTINGS.map((d) => d.key));
/** Retry the change in a fresh transaction that takes the market locks before role or key locks. */
class MakerTimingLocks extends Error {}

type TimingLock = Awaited<ReturnType<typeof lockMakerTimingMarkets>>;
type TimingChange = { rows: Awaited<ReturnType<typeof reconcileMakerTimingMarkets>>; at: Date };
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

/** admin_actions.target_type of a release setting's records. */
const TARGET_TYPE = 'release_setting';

const settingColumns = {
  key: schema.releaseSettings.key,
  status: schema.releaseSettings.status,
  // Not the bare column: drizzle would parse a JSON-looking string value a second time.
  value: storedReleaseSettingValue,
  updatedAt: schema.releaseSettings.updatedAt,
  updatedBy: schema.releaseSettings.updatedBy,
  nickname: schema.profiles.nickname,
};

interface SettingRow {
  key: string;
  status: ReleaseSettingStatus;
  value: unknown;
  updatedAt: Date;
  updatedBy: string;
  nickname: string | null;
}

/** A row as a change reads it under its key's lock. */
interface StoredState extends ReleaseSettingState {
  updatedAt: Date;
}

/** One item's change: its row under the key's lock, and the state it moves to. */
interface Change {
  definition: ReleaseSettingDefinition;
  current: StoredState | undefined;
  after: ReleaseSettingState & { value: ReleaseSettingValue | null };
}

function releaseSettingNotAllowed(reason: ReleaseSettingNotAllowedDetails['reason']): AppError {
  const messages = {
    stale: 'The release setting changed since the revision on screen',
    maker_timing_unavailable:
      'Unable to cancel and reconcile the affected market maker orders. No setting was changed.',
    loss_budget_unavailable:
      'The loss assessment is incomplete. The budget is unchanged and the stop remains in effect.',
  } as const satisfies Record<ReleaseSettingNotAllowedDetails['reason'], string>;
  return new AppError('RELEASE_SETTING_NOT_ALLOWED', {
    message: messages[reason],
    details: { reason },
  });
}

/**
 * `ReleaseSetting.revision`: the item's last change, and for the halt ratio also how many times
 * every bot was stopped (`stops`). A stop of bots already stopped changes no setting, yet an admin
 * who saw only the one before must not end it.
 */
function revisionOf(key: string, updatedAt: Date | undefined, stops: number): string {
  const changed = updatedAt?.toISOString() ?? 'unset';
  return key === MARKET_MAKER_HALT_AT_BP_SETTING.key ? `${changed}/${String(stops)}` : changed;
}

/**
 * Release settings (#170): the registry (what each item is) merged with `release_settings` (its
 * status and value); a registered key with no row is `undecided`, or holds the launch value it has
 * in force from the start (`releaseSettingState`). The only writer of that table — every change
 * appends its `release_setting_change` record in the same transaction, at an instant later than
 * the key's previous one, which the constraint trigger `release_settings_change_recorded` also
 * demands.
 *
 * One admin changes any item at once, with a reason, from the revision on screen (`stale`
 * otherwise). After any required market locks, every write re-reads the actor's role under the
 * admin-roles lock first, then takes the locks of the keys it changes, in key order.
 */
@Injectable()
export class ReleaseSettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RELEASE_SETTINGS_REGISTRY) private readonly registry: ReleaseSettingsRegistry,
    private readonly jobs: MarketJobs,
    private readonly publisher: MarketPublisher,
  ) {}

  /**
   * The reading server code uses: `undecided` with no value, or the value typed by the
   * definition's schema with its status — `test` and `proposal` included, in every environment:
   * the server only reports the status, and #149's launch check reviews every item that is not
   * approved (owner decision 2026-10-13~14; no deploy-tier switch). What an `undecided` item means
   * for the work is the registering issue's call. Only a definition registered in the registry is
   * read. A value applies to work started after it changed (owner decision 2026-10-13): read it
   * once when the work begins — inside that work's transaction (`executor`) when it has one —
   * and keep it for the work's whole life rather than reading it again later. The worker reads
   * through the same `getReleaseSetting` (@buddha/db) with RELEASE_SETTINGS; any failure is
   * INTERNAL here, with the reason as its cause.
   */
  async get<T extends ReleaseSettingValue>(
    definition: ReleaseSettingDefinition<T>,
    executor: Db | Tx = this.db,
  ): Promise<ReleaseSettingReading<T>> {
    try {
      return await getReleaseSetting(executor, this.registry, definition);
    } catch (error) {
      throw new AppError('INTERNAL', {
        message: `Release setting '${definition.key}' cannot be read`,
        cause: error,
      });
    }
  }

  /** Every registered item in registry order, or only those whose status is `status`. */
  async list(status?: ReleaseSettingStatus): Promise<ReleaseSetting[]> {
    const definitions = [...this.registry.values()];
    if (definitions.length === 0) return [];
    return (await this.read(definitions)).filter(
      (item) => status === undefined || item.status === status,
    );
  }

  /** #422. After the market locks, keep the stop and cancellations in one
   * transaction. A repeat still cleans up orders, without a fictitious setting change. */
  async stopMarketMakerSupply(tx: Tx, adminId: string, reason: string): Promise<void> {
    const definition = this.definition(MARKET_MAKER_HALT_AT_BP_SETTING.key);
    const states = await this.lockAndRead(tx, adminId, [definition.key]);
    const current = states.get(definition.key);
    const after = { status: 'undecided', value: null } as const;
    if (isReleaseSettingUnchanged(releaseSettingState(definition, current), after)) return;
    await this.write(tx, adminId, [{ definition, current, after }], reason);
  }

  /**
   * The end of a stop of every bot: the halt ratio as the change to 미정 found it, read from that
   * change's record, or its launch value when nothing was decided before. Refused unless the ratio
   * is 미정 (`not_stopped`) and is the very revision on the admin's screen (`stale`), which every
   * stop moves, so that a stop made since is never undone unseen. Answers what is in force now,
   * and the bot settings that still keep every bot stopped.
   */
  async resumeMarketMakerSupply(
    tx: Tx,
    adminId: string,
    reason: string,
    expectedRevision: string,
  ): Promise<ResumeAllMarketMakersResult> {
    const definition = this.definition(MARKET_MAKER_HALT_AT_BP_SETTING.key);
    const { key } = definition;
    const states = await this.lockAndRead(tx, adminId, [key]);
    const current = states.get(key);
    const refuse = (reason: 'not_stopped' | 'stale') =>
      new AppError('MARKET_MAKER_CONTROL_NOT_ALLOWED', { details: { reason } });
    if (releaseSettingState(definition, current).status !== 'undecided')
      throw refuse('not_stopped');
    if (revisionOf(key, current?.updatedAt, await this.stops(tx)) !== expectedRevision)
      throw refuse('stale');
    const [stop] = current
      ? await tx
          .select({ payload: schema.adminActions.payload })
          .from(schema.adminActions)
          .where(
            and(
              eq(schema.adminActions.type, 'release_setting_change'),
              eq(schema.adminActions.targetType, TARGET_TYPE),
              eq(schema.adminActions.targetId, key),
              eq(schema.adminActions.createdAt, current.updatedAt),
            ),
          )
      : [];
    const replaced = parseReleaseSettingChange(
      definition,
      releaseSettingChangePayloadSchema.safeParse(stop?.payload).data?.before ?? {
        status: 'undecided',
      },
    );
    const after =
      replaced.success && replaced.state.status !== 'undecided'
        ? replaced.state
        : ({ status: 'approved', value: MARKET_MAKER_HALT_AT_BP_SETTING.launch! } as const);
    await this.write(tx, adminId, [{ definition, current, after }], reason);
    const settings = await readMarketMakerSettings(tx, this.registry);
    return {
      haltAtBp: after.value as number,
      status: after.status,
      settings:
        settings.kind === 'ready'
          ? { status: 'ready', keys: [] }
          : { status: settings.reason, keys: settings.keys },
    };
  }

  /**
   * A change of one item, applied at once: the status/value rule and the item's schema first
   * (VALIDATION_ERROR naming `value`), then, under the key's lock, the revision the admin saw
   * (`stale`). A change that keeps the status and value as they are is refused (VALIDATION_ERROR,
   * path `[]`, RELEASE_SETTING_UNCHANGED_MESSAGE; owner decision 2026-10-13~14). The row and its
   * `release_setting_change` record hold the state before and after, the reason, the admin and one
   * instant. Nothing is written when any part fails.
   */
  async change(
    adminId: string,
    key: string,
    body: WithoutExpectedAccount<ReleaseSettingChangeBody>,
  ): Promise<ReleaseSetting> {
    const definition = this.definition(key);
    const parsed = parseReleaseSettingChange(definition, body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        message: 'Request validation failed',
        details: parsed.issues,
      });
    }
    const after = parsed.state;
    await this.apply(adminId, body.reason, [key], (states, stops) => {
      const current = states.get(key);
      if (revisionOf(key, current?.updatedAt, stops) !== body.expectedRevision)
        throw releaseSettingNotAllowed('stale');
      if (isReleaseSettingUnchanged(releaseSettingState(definition, current), after)) {
        throw new AppError('VALIDATION_ERROR', {
          message: 'The status and value are already the current ones',
          details: [{ path: [], message: RELEASE_SETTING_UNCHANGED_MESSAGE }],
        });
      }
      return [{ definition, current, after }];
    });
    return (await this.read([definition]))[0]!;
  }

  /**
   * Sets every item that is 미정 and has a launch value to it, as 승인됨, in one transaction with
   * one record each. Refused as `stale` unless `body.settings` names exactly those items, each at
   * the revision and with the launch value on screen: the admin confirmed that list, so a second
   * click, another admin's change or a release in between sets nothing unseen. Answers every item
   * as it is now.
   */
  async applyLaunchValues(
    adminId: string,
    body: WithoutExpectedAccount<ApplyLaunchValuesBody>,
  ): Promise<ReleaseSetting[]> {
    // Written in key order, as the readers that hold several rows lock them.
    const launched = [...this.registry.values()]
      .filter(({ launch }) => launch !== undefined)
      .sort((a, b) => (a.key < b.key ? -1 : 1));
    const confirmed = new Map(body.settings.map((item) => [item.key, item]));
    await this.apply(
      adminId,
      body.reason,
      launched.map(({ key }) => key),
      (states, stops) => {
        const changes = launched
          .map((definition) => ({ definition, current: states.get(definition.key) }))
          .filter(({ definition, current }) =>
            awaitsLaunchValue({
              status: releaseSettingState(definition, current).status,
              launchValue: definition.launch,
            }),
          );
        if (
          changes.length !== confirmed.size ||
          changes.some(({ definition: { key, launch }, current }) => {
            const seen = confirmed.get(key);
            return (
              seen?.expectedRevision !== revisionOf(key, current?.updatedAt, stops) ||
              !sameReleaseSettingJson(seen.expectedValue, launch)
            );
          })
        )
          throw releaseSettingNotAllowed('stale');
        return changes.map((change) => ({
          ...change,
          after: { status: 'approved', value: change.definition.launch! },
        }));
      },
    );
    return this.list();
  }

  /**
   * One admin's changes in one transaction: `decide` names them from the rows of `keys` under
   * their locks. Another maker timing, or none, cancels the outstanding quotes, and
   * their market locks come before the role and key locks: only a change that needs them starts
   * again with them, so a refused one never holds up supply. Work that holds several settings
   * may take them in another order (a bot's trial order), so a deadlock with it starts the whole
   * transaction again; when no attempt gets through, nothing is set (TRANSACTION_BUSY).
   */
  private async apply(
    adminId: string,
    reason: string,
    keys: string[],
    decide: (states: ReadonlyMap<string, StoredState>, stops: number) => Change[],
  ): Promise<void> {
    const attempt = (withMarkets: boolean) =>
      withTransactionRetry(this.db, async (tx) => {
        const locked = withMarkets ? await lockMakerTimingMarkets(tx) : null;
        const changes = decide(await this.lockAndRead(tx, adminId, keys), await this.stops(tx));
        const timed = changes.some(
          ({ definition, current, after }) =>
            makerTimingKeys.has(definition.key) &&
            releaseSettingState(definition, current).value !== after.value,
        );
        if (timed && !locked) throw new MakerTimingLocks();
        const timing = timed ? await this.stopTimedQuotes(tx, locked!, adminId) : null;
        await this.write(tx, adminId, changes, reason);
        return { changed: changes.map(({ definition }) => definition.key), timing };
      });
    const { changed, timing } = await attempt(false)
      .catch((error: unknown) => {
        if (error instanceof MakerTimingLocks) return attempt(true);
        throw error;
      })
      .catch((error: unknown) => {
        if (error instanceof TransactionBusyError)
          throw new AppError('TRANSACTION_BUSY', { cause: error });
        throw error;
      });
    await this.refreshMakers(changed, timing);
  }

  /** #426. A quote keeps the timing it was made with, so another value ends every quote. A change
   * of the status alone does not. */
  private async stopTimedQuotes(
    tx: Tx,
    locked: TimingLock,
    adminId: string,
  ): Promise<TimingChange> {
    try {
      const rows = await reconcileMakerTimingMarkets(tx, locked, adminId);
      return { rows, at: await clockTimestamp(tx) };
    } catch (error) {
      if (error instanceof MarketMakerControlError)
        throw releaseSettingNotAllowed('maker_timing_unavailable');
      throw error;
    }
  }

  /** #425. Never wait for a market while holding a setting lock. Re-read
   * eligibility after commit. A stale plan or unavailable queue is also
   * covered by the regular settings scan. An applied change stays applied. */
  async refreshMakers(keys: readonly string[], timing: TimingChange | null = null): Promise<void> {
    if (timing) {
      const changed = timing.rows.filter((row) => row.bookChanged).map((row) => row.marketId);
      await Promise.all([
        changed.length ? this.publisher.publishBook(changed, timing.at) : undefined,
        timing.rows.length ? this.jobs.refreshMarketMakers(timing.rows) : undefined,
      ]);
      return;
    }
    if (!keys.some((key) => makerInputs.has(key) && !makerTimingKeys.has(key))) return;
    try {
      const work = await invalidateMakerPlans(this.db, false);
      await this.jobs.refreshMarketMakers(work);
    } catch {
      Logger.warn('Maker refresh deferred to the settings scan', ReleaseSettingsService.name);
    }
  }

  /**
   * The change records, newest first (keyset over admin_actions' `(created_at, id)`), of one key
   * when `key` is given. A key no longer registered keeps its history, with no label.
   */
  async listChanges(
    key: string | undefined,
    cursor: string | undefined,
    limit: number,
  ): Promise<Page<ReleaseSettingChange>> {
    const keyset = decodeKeyset(cursor, 'uuid');
    const rows = await this.db
      .select({
        id: schema.adminActions.id,
        adminId: schema.adminActions.adminId,
        payload: schema.adminActions.payload,
        createdAt: schema.adminActions.createdAt,
        nickname: schema.profiles.nickname,
      })
      .from(schema.adminActions)
      .innerJoin(schema.profiles, eq(schema.profiles.userId, schema.adminActions.adminId))
      .where(
        and(
          eq(schema.adminActions.type, 'release_setting_change'),
          key === undefined
            ? undefined
            : and(
                eq(schema.adminActions.targetType, TARGET_TYPE),
                eq(schema.adminActions.targetId, key),
              ),
          keyset
            ? keysetPredicate(schema.adminActions.createdAt, schema.adminActions.id, keyset, 'uuid')
            : undefined,
        ),
      )
      .orderBy(desc(schema.adminActions.createdAt), desc(schema.adminActions.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const kept = hasMore ? rows.slice(0, limit) : rows;
    const last = kept.at(-1);
    return {
      items: kept.map((row) => {
        const payload = releaseSettingChangePayloadSchema.safeParse(row.payload);
        if (!payload.success) {
          throw new AppError('INTERNAL', {
            message: `admin_actions ${row.id} is not a release setting change`,
            cause: payload.error,
          });
        }
        const { key: changedKey, before, after, reason } = payload.data;
        const definition = this.registry.get(changedKey);
        return {
          id: row.id,
          key: changedKey,
          label: definition?.label ?? null,
          before: releaseSettingState(definition, before),
          after: releaseSettingState(definition, after),
          reason,
          actor: { id: row.adminId, nickname: row.nickname },
          createdAt: row.createdAt.toISOString(),
        };
      }),
      nextCursor: hasMore && last ? encodeKeyset({ createdAt: last.createdAt, id: last.id }) : null,
    };
  }

  // ---- internals ----------------------------------------------------------------------------

  private definition(key: string): ReleaseSettingDefinition {
    const definition = this.registry.get(key);
    if (!definition) throw new AppError('NOT_FOUND', { message: 'Release setting not found' });
    return definition;
  }

  /** The items as they stand. */
  private async read(definitions: readonly ReleaseSettingDefinition[]): Promise<ReleaseSetting[]> {
    // The stops first: one made between the two reads leaves the older revision, never the newer.
    const stops = await this.stops(this.db);
    const rows = await this.rows(
      this.db,
      definitions.map(({ key }) => key),
    );
    return definitions.map((item) => this.toReleaseSetting(item, rows.get(item.key), stops));
  }

  /**
   * How many times every bot was stopped. The records are never deleted, and a stop writes its own
   * under the halt ratio's lock, so under that lock no stop is missed. The stop never asks this.
   */
  private async stops(reader: Reader): Promise<number> {
    const [row] = await reader
      .select({ n: count() })
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'market_maker_stop_all'));
    return row!.n;
  }

  private toReleaseSetting(
    definition: ReleaseSettingDefinition,
    row: SettingRow | undefined,
    stops: number,
  ): ReleaseSetting {
    // As stored, not re-parsed: a value a changed definition no longer accepts stays visible here
    // so an admin can replace it (`get` refuses to hand it to server code).
    const state = releaseSettingState(definition, row);
    return {
      key: definition.key,
      label: definition.label,
      unit: definition.unit,
      description: definition.description,
      valueSchema: releaseSettingValueJsonSchema(definition),
      ...state,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      // Every account has a profile (`create_profile_for_user`); the join is LEFT only so that a
      // missing one could never hide a stored value behind `undecided`.
      updatedBy: row ? { id: row.updatedBy, nickname: row.nickname } : null,
      revision: revisionOf(definition.key, row?.updatedAt, stops),
      // A stop before any ratio was decided changes no setting, and leaves no row.
      holdsMakerStop:
        definition.key === MARKET_MAKER_HALT_AT_BP_SETTING.key &&
        state.status === 'undecided' &&
        (row !== undefined || stops > 0),
      launchValue: definition.launch ?? null,
    };
  }

  /**
   * The rows of `keys` for one admin's change: the shared admin-roles lock and FORBIDDEN unless
   * `adminId` is an open admin now, then the keys' locks in key order. Two first changes of one key
   * would both find no row and collide on the primary key; two later ones would each record a
   * `before` the other overwrote. Transaction-scoped, like `lockMarket`, and taken before the clock
   * is read.
   */
  private async lockAndRead(
    tx: Tx,
    adminId: string,
    keys: string[],
  ): Promise<Map<string, StoredState>> {
    await lockAdminRoles(tx, 'shared');
    const [admin] = await tx
      .select({ role: schema.profiles.role, closedAt: schema.profiles.closedAt })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, adminId));
    if (admin?.role !== 'admin' || admin.closedAt !== null) {
      throw new AppError('FORBIDDEN', { message: 'Admin only' });
    }
    await lockReleaseSettings(tx, keys, 'write');
    const rows = await tx
      .select({
        key: schema.releaseSettings.key,
        status: schema.releaseSettings.status,
        value: storedReleaseSettingValue,
        updatedAt: schema.releaseSettings.updatedAt,
      })
      .from(schema.releaseSettings)
      .where(inArray(schema.releaseSettings.key, keys));
    return new Map(rows.map(({ key, ...state }) => [key, state]));
  }

  /**
   * The rows and their `release_setting_change` records, by `actorId`, at one instant strictly
   * after the changes these ones waited for: the clock has millisecond precision, so a change
   * right behind another can read that change's instant again (or an earlier one, should the clock
   * step back). One key's records then sort in the order they were made — the change log and each
   * `before` → `after` chain — and `release_settings_change_recorded` refuses an UPDATE that does
   * not move `updated_at` forward.
   */
  private async write(tx: Tx, actorId: string, changes: Change[], reason: string): Promise<void> {
    const clock = await clockTimestamp(tx);
    const changedAt = new Date(
      Math.max(
        clock.getTime(),
        ...changes.map(({ current }) => (current?.updatedAt.getTime() ?? -Infinity) + 1),
      ),
    );
    const records = await tx
      .insert(schema.adminActions)
      .values(
        changes.map(({ definition, current, after }) => ({
          adminId: actorId,
          type: 'release_setting_change' as const,
          targetType: TARGET_TYPE,
          targetId: definition.key,
          payload: {
            key: definition.key,
            // The state this change replaces, a value in force or undecided when there is no row:
            // the table's trigger refuses, at commit, a record whose `before` is anything else.
            before: releaseSettingState(definition, current),
            after,
            reason,
          } satisfies ReleaseSettingChangePayload,
          createdAt: changedAt,
        })),
      )
      .returning({ id: schema.adminActions.id, key: schema.adminActions.targetId });
    await tx
      .insert(schema.releaseSettings)
      .values(
        changes.map(({ definition, after }) => ({
          key: definition.key,
          status: after.status,
          value: after.value,
          updatedAt: changedAt,
          updatedBy: actorId,
        })),
      )
      .onConflictDoUpdate({
        target: schema.releaseSettings.key,
        set: {
          status: sql`excluded.status`,
          value: sql`excluded.value`,
          updatedAt: sql`excluded.updated_at`,
          updatedBy: sql`excluded.updated_by`,
        },
      });
    const budget = changes.find(
      ({ definition }) => definition.key === MARKET_MAKER_LOSS_BUDGET_COIN_SETTING.key,
    );
    if (budget) {
      const applied = await applyMarketMakerLossBudgetChange(
        tx,
        budget.current?.value,
        budget.after.value,
        records.find(({ key }) => key === budget.definition.key)!.id,
      );
      if (!applied) throw releaseSettingNotAllowed('loss_budget_unavailable');
    }
  }

  /** Stored rows of `keys` with the nickname of whoever changed each last. */
  private async rows(reader: Reader, keys: string[]): Promise<Map<string, SettingRow>> {
    const rows = await reader
      .select(settingColumns)
      .from(schema.releaseSettings)
      .leftJoin(schema.profiles, eq(schema.profiles.userId, schema.releaseSettings.updatedBy))
      .where(inArray(schema.releaseSettings.key, keys));
    return new Map(rows.map((row) => [row.key, row]));
  }
}
