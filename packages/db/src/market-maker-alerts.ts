import type { Db } from './client.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Outbox writes still commit with the incident, but a failed monitoring
 * query or delivery insert must not undo a protection entry or retry stop. */
export async function monitorMakerIncident(tx: Tx, monitor: (savepoint: Tx) => Promise<void>) {
  try {
    await tx.transaction(monitor);
  } catch {
    // Never expose raw provider, recipient or run data in the fallback log.
    console.warn('Market maker alert could not be recorded');
  }
}
