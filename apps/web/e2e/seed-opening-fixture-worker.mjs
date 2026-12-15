/**
 * The seed-opening fixture's child process (ADR-0213, ADR-0227; seed-opening-fixture.ts forks it).
 * A seed 개장 예정 market (ADR-0210) is one only a seed before ADR-0227 made — inserted SCHEDULED
 * with no review, or a seed draft it moved there — and a seed draft (ADR-0227) one only the seed
 * makes — its status event the seed's insert — and no route makes either, so this makes them as
 * the seed leaves them (`createSeedScheduledMarket`, `createSeedDraftMarket`, @buddha/db/test, the
 * API's and the worker's integration tests' own), in the spec's category and as the spec's admin,
 * as the API's role (buddha_app).
 *
 * The URLs are validated before the database graph is imported or a connection opened — the
 * correction fixture's boundary (`correctionFixtureUrls`: a local test profile or the repository's
 * disposable CI service only; importing that module starts nothing) — and only the app URL is
 * connected. No advisory lock: the markets are new, in a category the spec has just made.
 */
import { datedMarketEvidence } from './market-evidence.mjs';
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

/** Replaces any database URL in a message, so nothing of the environment reaches a log. */
function sanitized(error) {
  return String(error instanceof Error ? error.message : 'Seed-opening E2E fixture failed').replace(
    /postgres(?:ql)?:\/\/\S+/g,
    '[database URL]',
  );
}

/** The seed's two ways into 개장 예정 (`CreateSeedScheduledMarketInput.shape`). */
const SHAPES = new Set(['created', 'promoted']);

async function startWorker() {
  // Validate before importing the DB graph or opening a connection, even for direct invocation.
  const urls = correctionFixtureUrls();
  if (new URL(urls.appUrl).username !== 'buddha_app') {
    throw new Error('Seed-opening E2E fixture requires the application role');
  }
  if (!process.send) throw new Error('Seed-opening E2E fixture requires a parent IPC channel');
  const [{ createDb, closeDb, schema }, { createSeedDraftMarket, createSeedScheduledMarket }] =
    await Promise.all([import('@buddha/db'), import('@buddha/db/test')]);
  const db = createDb(urls.appUrl, {
    max: 2,
    applicationName: 'e2e-seed-opening',
    onPoolError: () => {},
  });
  let closing;
  const close = () => (closing ??= closeDb(db));
  const stop = () => {
    void close().finally(() => process.exit(0));
  };
  process.once('disconnect', stop);
  process.once('SIGTERM', stop);
  const ready = (async () => {
    const { rows } = await db.$client.query(
      'SELECT current_database() AS name, current_user AS app_role',
    );
    if (rows[0]?.name !== urls.database || rows[0]?.app_role !== 'buddha_app') {
      throw new Error('Seed-opening E2E database or role mismatch');
    }
  })();
  void ready.catch(() => undefined);

  async function operation(name, args) {
    await ready;
    if (name === 'ready') return null;
    if (name === 'close') {
      await close();
      return null;
    }
    if (name === 'seedEvidence') {
      // Global setup can run again on this same test stack. Keep the first observation (#437).
      await db
        .insert(schema.collectedItems)
        .values(datedMarketEvidence())
        .onConflictDoNothing({ target: schema.collectedItems.canonicalUrl });
      return null;
    }
    if (name === 'seedScheduled' || name === 'seedDraft') {
      const categoryId = Number(args.categoryId);
      const closeAt = Number(args.closeAt);
      if (!Number.isSafeInteger(categoryId) || categoryId < 1) {
        throw new Error('Seed-opening E2E fixture takes a category id');
      }
      if (!Number.isSafeInteger(closeAt) || closeAt <= Date.now()) {
        throw new Error('Seed-opening E2E fixture takes a close ahead');
      }
      const fields = {
        createdBy: String(args.createdBy),
        categoryId,
        closeAt: new Date(closeAt),
        slug: String(args.slug),
        title: String(args.title),
        // The submission's open-items check wants a tag (#17); the seed's markets have theirs.
        tags: ['시드일괄개장'],
      };
      if (name === 'seedDraft') {
        const market = await createSeedDraftMarket(db, fields);
        return { id: market.id, slug: market.slug };
      }
      if (!SHAPES.has(args.shape)) throw new Error('Seed-opening E2E fixture takes a seed shape');
      const market = await createSeedScheduledMarket(db, { ...fields, shape: args.shape });
      return { id: market.id, slug: market.slug };
    }
    throw new Error('Unknown seed-opening E2E fixture operation');
  }

  let sequence = Promise.resolve();
  process.on('message', (message) => {
    sequence = sequence.then(async () => {
      const { id, operation: name, args } = message;
      try {
        const data = await operation(name, args);
        process.send({ id, data }, () => {
          if (name === 'close') process.disconnect();
        });
      } catch (error) {
        process.send({ id, error: sanitized(error) });
      }
    });
  });
  process.send({ id: 0, data: 'boot' });
}

if (process.argv[2] === 'seed-opening-fixture-worker') {
  startWorker().catch((error) => {
    // Validation and loader failures contain no environment values; never print an error stack.
    process.stderr.write(`${sanitized(error)}\n`);
    process.exit(1);
  });
}
