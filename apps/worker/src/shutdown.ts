/**
 * How long a shutdown waits for the answer to a running generation call before it aborts the call.
 * A call may take up to four minutes (CLAUDE_LIMITS), too long for a deploy to wait. The aborted
 * call keeps its whole reservation, because the provider may still bill it.
 */
export const GENERATION_DRAIN_MS = 30_000;

/** The whole shutdown: after that wait, the time to settle an aborted call and close everything. */
export const SHUTDOWN_TIMEOUT_MS = GENERATION_DRAIN_MS + 15_000;

/** Gives a running generation call its share of the shutdown to answer, and then aborts it. */
export function stopGenerationAfterDrain(stop: AbortController): void {
  setTimeout(() => stop.abort(), GENERATION_DRAIN_MS).unref();
}
