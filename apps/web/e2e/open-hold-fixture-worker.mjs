/**
 * The 공개 보류 fixture's child process (#406, ADR-0228; open-hold-fixture.ts forks it). One
 * market of the acceptance criteria no route makes, so this makes it as the API's and the worker's
 * integration tests do (@buddha/db/test) — `forceVersion`: an approved 개장 예정 market whose 내용
 * 버전 moved past the version its approval approved (AC 1) — what `markets_keep_content_version`
 * refuses every writer, so only the owner's disabled-guard transaction makes it
 * (`forceContentVersionForTest`, the owner URL).
 *
 * The URLs are validated before the database graph is imported or a connection opened — the
 * correction fixture's boundary (`correctionFixtureUrls`: a local test profile or the repository's
 * disposable CI service only; importing that module starts nothing). The app URL is connected; the
 * owner URL only by `forceVersion`'s one transaction.
 */
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

/** Replaces any database URL in a message, so nothing of the environment reaches a log. */
function sanitized(error) {
  return String(error instanceof Error ? error.message : 'Open-hold E2E fixture failed').replace(
    /postgres(?:ql)?:\/\/\S+/g,
    '[database URL]',
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function startWorker() {
  // Validate before importing the DB graph or opening a connection, even for direct invocation.
  const urls = correctionFixtureUrls();
  if (!process.send) throw new Error('Open-hold E2E fixture requires a parent IPC channel');
  // `forceContentVersionForTest` reads the owner URL from the test variables: these, validated.
  process.env.TEST_DATABASE_URL = urls.appUrl;
  process.env.TEST_DATABASE_MIGRATE_URL = urls.migrateUrl;
  const [{ createDb, closeDb }, { forceContentVersionForTest }] = await Promise.all([
    import('@buddha/db'),
    import('@buddha/db/test'),
  ]);
  const db = createDb(urls.appUrl, {
    max: 2,
    applicationName: 'e2e-open-hold',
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
    const { rows } = await db.$client.query('SELECT current_database() AS name');
    if (rows[0]?.name !== urls.database) throw new Error('Open-hold E2E database mismatch');
  })();
  void ready.catch(() => undefined);

  async function operation(name, args) {
    await ready;
    if (name === 'ready') return null;
    if (name === 'close') {
      await close();
      return null;
    }
    if (name === 'forceVersion') {
      const marketId = String(args.marketId);
      if (!UUID.test(marketId)) throw new Error('Open-hold E2E fixture takes a market id');
      const { rows } = await db.$client.query(
        'SELECT status, content_version AS version FROM markets WHERE id = $1',
        [marketId],
      );
      const market = rows[0];
      if (market?.status !== 'scheduled') throw new Error('Open-hold E2E market is not scheduled');
      await forceContentVersionForTest(marketId, market.version + 1);
      return { version: market.version + 1 };
    }
    throw new Error('Unknown open-hold E2E fixture operation');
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

if (process.argv[2] === 'open-hold-fixture-worker') {
  startWorker().catch((error) => {
    // Validation and loader failures contain no environment values; never print an error stack.
    process.stderr.write(`${sanitized(error)}\n`);
    process.exit(1);
  });
}
