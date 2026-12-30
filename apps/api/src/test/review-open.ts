/**
 * What an approval names of the scheduled open its screen read (`approveMarketReviewBodySchema`):
 * the stored instant kept as '예약' while it is ahead, else '즉시'.
 */
export function reviewedOpen(scheduledOpenAt: Date | null) {
  const stored = scheduledOpenAt?.toISOString() ?? null;
  return {
    ...(scheduledOpenAt !== null && scheduledOpenAt.getTime() > Date.now()
      ? { openTiming: 'scheduled' as const, scheduledOpenAt: scheduledOpenAt.toISOString() }
      : { openTiming: 'immediate' as const }),
    expectedScheduledOpenAt: stored,
  };
}
